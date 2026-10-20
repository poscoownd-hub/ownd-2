// 결정론적 한국어 발화 파서 (규칙·사전 기반, 생성형 모델 사용 안 함).
// 열린 값(종목·날짜·시간·인원·금액·지역·거리·설비)을 추출하고, 같은 절의 표현으로 강제성(필수/선호/철회)을 판정한다.
// 지원하지 않는 표현은 값을 만들어내지 않고 PENDING(확인 질문) 또는 unparsed로 남긴다.

import type { AmenityKey, ConditionPayload, LocalDate } from "../contract/entities.ts"
import type { ConditionDimension, ConditionKind } from "../contract/enums.ts"
import { REGIONS, SPORTS, facetSpec, AMENITY_LABELS } from "../contract/taxonomy.ts"
import { addDays, pad2, toLocalParts, weekdayOf, diffDays } from "./time.ts"

export const PARSER_VERSION = "ko-rule-parser@1"

export type Modality = "REQUIRED" | "PREFERRED" | "RETRACT" | "NONE"

export interface ParsedValue {
  dimension: ConditionDimension
  facet: string
  kind: ConditionKind
  payload: ConditionPayload
  /** 같은 절의 표현에서 판정한 강제성 */
  modality: Modality
  /** "제일 중요/최우선" 같은 강조 → HIGH */
  emphasis: boolean
  /** 값이 불완전·모호해 확인이 필요한 경우 사유 (→ PENDING) */
  pendingReason: string | null
  options?: Array<{ label: string; payload: ConditionPayload }>
  clauseIndex: number
  matched: string
  /** 같은 요구인지 판단하는 키 (facet 또는 facet:값) */
  identity: string
  /** 기본 mode(표현이 없을 때) */
  defaultMode: "FILTER" | "RANK"
}

export interface ParseContext {
  now: Date
  timezone: string
  hasSearchCenter: boolean
}

export interface ParseResult {
  parserVersion: string
  maskedText: string
  clauses: string[]
  values: ParsedValue[]
  /** 값 추출 후 남은 절 조각 (판단기 입력) */
  fragments: Array<{ clauseIndex: number; text: string; modality: Modality; emphasis: boolean }>
}

// ── 표현 사전 ─────────────────────────────────────────────
const RETRACT_RE = /상관\s*없|상관\s*안|빼\s*줘|빼\s*주|빼고|무관|안\s*따져|신경\s*안|없어도\s*(?:돼|되|괜찮)|필요\s*없|안\s*중요|아무\s*데나|어디든|언제든/
const REQUIRED_RE = /꼭|반드시|필수|무조건|돼야|되어야|있어야|이어야|여야\s|여야$|필요해|필요하/
const PREFERRED_RE = /좀|가능하면|가능한\s*한|웬만하면|되도록|면\s*좋겠|으면\s*좋|면\s*좋아|선호|이왕이면|되면\s*좋|했으면/
const EMPHASIS_RE = /제일|가장|최우선|무엇보다|젤\s|우선적으로/

export function detectModality(clause: string): { modality: Modality; emphasis: boolean } {
  const emphasis = EMPHASIS_RE.test(clause)
  if (RETRACT_RE.test(clause)) return { modality: "RETRACT", emphasis }
  if (REQUIRED_RE.test(clause)) return { modality: "REQUIRED", emphasis }
  if (PREFERRED_RE.test(clause)) return { modality: "PREFERRED", emphasis }
  return { modality: "NONE", emphasis }
}

/** 개인정보 마스킹(전화번호·이메일·긴 숫자열) */
export function maskPii(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[이메일]")
    .replace(/01[016789][-\s]?\d{3,4}[-\s]?\d{4}/g, "[전화번호]")
    .replace(/\d{8,}/g, "[번호]")
}

export function splitClauses(text: string): string[] {
  return text
    .split(/[,.!?\n;]+|(?<=(?:건데|는데|인데|하고|이고|면서))\s+|\s+(?:그리고|근데|그런데|그리고요)\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

const KOREAN_COUNT: Record<string, number> = {
  혼자: 1, 둘: 2, 셋: 3, 넷: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10,
  한: 1, 두: 2, 세: 3, 네: 4,
}
const WEEKDAY_CHAR: Record<string, number> = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 }
const PERIODS: Record<string, { from: string; to: string; label: string }> = {
  새벽: { from: "00:00", to: "06:00", label: "새벽" },
  아침: { from: "06:00", to: "10:00", label: "아침" },
  오전: { from: "06:00", to: "12:00", label: "오전" },
  점심: { from: "11:00", to: "14:00", label: "점심" },
  낮: { from: "12:00", to: "17:00", label: "낮" },
  오후: { from: "12:00", to: "18:00", label: "오후" },
  저녁: { from: "18:00", to: "22:00", label: "저녁" },
  밤: { from: "20:00", to: "24:00", label: "밤" },
  퇴근후: { from: "18:00", to: "23:00", label: "퇴근 후" },
}
const AMENITY_WORDS: Array<{ re: RegExp; key: AmenityKey }> = [
  { re: /샤워(?:실|장|시설)?/, key: "SHOWER" },
  { re: /락커|라커|사물함/, key: "LOCKER" },
  { re: /(?:장비|라켓|용품)\s*대여|대여/, key: "EQUIPMENT_RENTAL" },
  { re: /에어컨|냉방/, key: "AIR_CONDITIONING" },
  { re: /(?:야간\s*)?조명/, key: "LIGHTING" },
  { re: /탈의실/, key: "CHANGING_ROOM" },
  { re: /와이파이|wifi/i, key: "WIFI" },
]

function fmtMoney(n: number): string {
  return n % 10000 === 0 ? `${n / 10000}만원` : `${n.toLocaleString("ko-KR")}원`
}

/** 시 + 시간대 표현 → 24시간 hour. 모호하면 null */
function toHour24(period: string | undefined, h: number): number | null {
  if (h < 0 || h > 24) return null
  if (!period) return h >= 12 ? h : null
  if (["오후", "저녁", "밤", "낮"].includes(period)) {
    if (period === "낮" && h >= 11) return h
    return h === 12 ? (period === "밤" ? 24 : 12) : h + 12
  }
  if (period === "오전" || period === "아침" || period === "새벽") return h === 12 ? 0 : h
  return null
}

interface Span {
  start: number
  end: number
}

export function parseUtterance(rawText: string, ctx: ParseContext): ParseResult {
  const maskedText = maskPii(rawText.trim())
  const clauses = splitClauses(maskedText)
  const today = toLocalParts(ctx.now, ctx.timezone).date
  const values: ParsedValue[] = []
  const fragments: ParseResult["fragments"] = []

  clauses.forEach((clause, clauseIndex) => {
    const { modality, emphasis } = detectModality(clause)
    const used: Span[] = []
    const free = (s: number, e: number) => !used.some((u) => s < u.end && e > u.start)
    const take = (s: number, e: number) => used.push({ start: s, end: e })
    const push = (v: Omit<ParsedValue, "modality" | "emphasis" | "clauseIndex" | "kind" | "dimension"> & { dimension?: ConditionDimension }) => {
      const spec = facetSpec(v.facet)!
      values.push({ ...v, dimension: v.dimension ?? spec.dimension, kind: spec.kind, modality, emphasis, clauseIndex })
    }
    /** 정규식 전체 매치를 순회하며 아직 쓰지 않은 구간만 처리 */
    const each = (re: RegExp, fn: (m: RegExpExecArray) => boolean | void) => {
      const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")
      let m: RegExpExecArray | null
      while ((m = g.exec(clause))) {
        const s = m.index
        const e = s + m[0].length
        if (m[0].length === 0) {
          g.lastIndex++
          continue
        }
        if (!free(s, e)) continue
        if (fn(m) !== false) take(s, e)
      }
    }

    // ── 날짜 ──
    each(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/, (m) => {
      const mm = Number(m[1])
      const dd = Number(m[2])
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return false
      let y = Number(today.slice(0, 4))
      let date = `${y}-${pad2(mm)}-${pad2(dd)}`
      if (date < today) date = `${++y}-${pad2(mm)}-${pad2(dd)}`
      push(dateValue(date, `${mm}월 ${dd}일`, m[0]))
    })
    each(/내일\s*모레|모레/, (m) => push(dateValue(addDays(today, 2), "모레", m[0])))
    each(/오늘|금일/, (m) => push(dateValue(today, "오늘", m[0])))
    each(/내일/, (m) => push(dateValue(addDays(today, 1), "내일", m[0])))
    each(/글피/, (m) => push(dateValue(addDays(today, 3), "글피", m[0])))
    each(/(이번\s*주|다음\s*주|담주)\s*(월|화|수|목|금|토|일)요일/, (m) => {
      const next = !m[1].startsWith("이번")
      const monday = addDays(today, -((weekdayOf(today) + 6) % 7))
      const offset = (WEEKDAY_CHAR[m[2]] + 6) % 7 // 월=0 … 일=6
      const date = addDays(monday, offset + (next ? 7 : 0))
      const label = `${next ? "다음 주" : "이번 주"} ${m[2]}요일`
      const v = dateValue(date, label, m[0])
      if (date < today) v.pendingReason = `${label}은(는) 이미 지난 날짜예요. 날짜를 다시 알려주세요.`
      push(v)
    })
    each(/(이번\s*주|다음\s*주|담주)?\s*주말/, (m) => {
      const next = !!m[1] && !m[1].startsWith("이번")
      const monday = addDays(today, -((weekdayOf(today) + 6) % 7))
      let sat = addDays(monday, 5 + (next ? 7 : 0))
      const sun = addDays(sat, 1)
      if (sat < today) sat = today
      push({
        facet: "date",
        identity: "date",
        payload: { op: "BETWEEN", value: { from: sat, to: sun }, unit: "LOCAL_DATE", label: next ? "다음 주말" : "이번 주말" },
        pendingReason: sun < today ? "이미 지난 주말이에요." : null,
        matched: m[0],
        defaultMode: "FILTER",
      })
    })
    each(/(월|화|수|목|금|토|일)요일/, (m) => {
      const target = WEEKDAY_CHAR[m[1]]
      const delta = (target - weekdayOf(today) + 7) % 7
      push(dateValue(addDays(today, delta), `${m[1]}요일`, m[0]))
    })
    each(/(\d{1,2})\s*\/\s*(\d{1,2})(?!\s*\d)/, (m) => {
      const mm = Number(m[1])
      const dd = Number(m[2])
      if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return false
      let y = Number(today.slice(0, 4))
      let date = `${y}-${pad2(mm)}-${pad2(dd)}`
      if (date < today) date = `${++y}-${pad2(mm)}-${pad2(dd)}`
      push(dateValue(date, `${mm}월 ${dd}일`, m[0]))
    })
    each(/(\d{1,2})\s*일(?!간|동안|요일|권|정)/, (m) => {
      const dd = Number(m[1])
      if (dd < 1 || dd > 31) return false
      let [y, mo] = today.split("-").map(Number)
      let date = `${y}-${pad2(mo)}-${pad2(dd)}`
      if (date < today) {
        mo += 1
        if (mo > 12) {
          mo = 1
          y += 1
        }
        date = `${y}-${pad2(mo)}-${pad2(dd)}`
      }
      push(dateValue(date, `${Number(date.slice(5, 7))}월 ${dd}일`, m[0]))
    })

    // ── 시간 ──
    const P = "(새벽|아침|오전|점심|낮|오후|저녁|밤)?"
    const H = "(\\d{1,2})\\s*시(?!간)(?:\\s*(\\d{1,2})\\s*분|\\s*(반))?"
    each(new RegExp(`${P}\\s*${H}\\s*(?:~|-|부터|에서)\\s*${P}\\s*${H}(?:\\s*까지)?`), (m) => {
      const p1 = m[1]
      const p2 = m[5] ?? p1
      const h1 = toHour24(p1 ?? (Number(m[2]) >= 12 ? undefined : p2), Number(m[2]))
      const h2 = toHour24(p2, Number(m[6]))
      const min1 = m[4] ? 30 : Number(m[3] ?? 0)
      const min2 = m[8] ? 30 : Number(m[7] ?? 0)
      if (h1 === null || h2 === null) {
        push({
          facet: "time_range",
          identity: "time_range",
          payload: { op: "BETWEEN", value: { from: "", to: "" }, unit: "LOCAL_TIME", label: m[0] },
          pendingReason: "오전인지 오후인지 알려주세요.",
          options: ["오전", "오후"].map((pp) => {
            const a = toHour24(pp, Number(m[2])) ?? 0
            const b = toHour24(pp, Number(m[6])) ?? 0
            return { label: `${pp} ${m[2]}시~${m[6]}시`, payload: timePayload(`${pad2(a)}:${pad2(min1)}`, `${pad2(b)}:${pad2(min2)}`) }
          }),
          matched: m[0],
          defaultMode: "FILTER",
        })
        return
      }
      const from = `${pad2(h1)}:${pad2(min1)}`
      const to = `${pad2(h2)}:${pad2(min2)}`
      const v: Omit<ParsedValue, "modality" | "emphasis" | "clauseIndex" | "kind" | "dimension"> = {
        facet: "time_range",
        identity: "time_range",
        payload: timePayload(from, to),
        pendingReason: from >= to ? "끝나는 시각이 시작 시각보다 빨라요. 시간을 다시 알려주세요." : null,
        matched: m[0],
        defaultMode: "FILTER",
      }
      push(v)
    })
    each(/(\d{1,2}):(\d{2})\s*(?:~|-|부터)\s*(\d{1,2}):(\d{2})/, (m) => {
      const from = `${pad2(Number(m[1]))}:${m[2]}`
      const to = `${pad2(Number(m[3]))}:${m[4]}`
      push({ facet: "time_range", identity: "time_range", payload: timePayload(from, to), pendingReason: from >= to ? "시간 범위가 올바르지 않아요." : null, matched: m[0], defaultMode: "FILTER" })
    })
    each(new RegExp(`${P}\\s*${H}(\\s*(?:이후|부터|넘어서|이전|전에|전|까지))?`), (m) => {
      const h = toHour24(m[1], Number(m[2]))
      const min = m[4] ? 30 : Number(m[3] ?? 0)
      const suffix = (m[5] ?? "").trim()
      if (h === null) {
        const raw = Number(m[2])
        push({
          facet: "time_range",
          identity: "time_range",
          payload: { op: "BETWEEN", value: { from: "", to: "" }, unit: "LOCAL_TIME", label: `${raw}시` },
          pendingReason: `${raw}시가 오전인지 오후인지 알려주세요.`,
          options: [
            { label: `오전 ${raw}시`, payload: hourPayload(raw === 12 ? 0 : raw, min, suffix) },
            { label: `오후 ${raw}시`, payload: hourPayload(raw === 12 ? 12 : raw + 12, min, suffix) },
          ],
          matched: m[0],
          defaultMode: "FILTER",
        })
        return
      }
      push({ facet: "time_range", identity: "time_range", payload: hourPayload(h, min, suffix), pendingReason: null, matched: m[0], defaultMode: "FILTER" })
    })
    each(/(\d{1,2}):(\d{2})/, (m) => {
      const h = Number(m[1])
      if (h > 23) return false
      push({ facet: "time_range", identity: "time_range", payload: hourPayload(h, Number(m[2]), ""), pendingReason: null, matched: m[0], defaultMode: "FILTER" })
    })
    each(/퇴근\s*후|새벽|아침|오전|점심|오후|저녁|밤(?!새)/, (m) => {
      const key = m[0].replace(/\s/g, "")
      const p = PERIODS[key]
      if (!p) return false
      push({ facet: "time_range", identity: "time_range", payload: { ...timePayload(p.from, p.to), label: p.label }, pendingReason: null, matched: m[0], defaultMode: "FILTER" })
    })

    // ── 인원 ──
    each(/(\d{1,3})\s*(?:명|인)(?!분|용)/, (m) => {
      const n = Number(m[1])
      if (n < 1 || n > 200) return false
      push(partyValue(n, m[0]))
    })
    each(/(혼자|둘|셋|넷|다섯|여섯|일곱|여덟|아홉|열)이서|(혼자)|(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s*명/, (m) => {
      const word = m[1] ?? m[2] ?? m[3]
      const n = KOREAN_COUNT[word]
      if (!n) return false
      push(partyValue(n, m[0]))
    })

    // ── 금액 ──
    const priceQualifier = /^\s*(?:이하|이내|까지|미만|안쪽|아래|넘지\s*않|안\s*넘|선)/
    const pushPrice = (amount: number, m: RegExpExecArray) => {
      const after = clause.slice(m.index + m[0].length)
      const q = priceQualifier.exec(after)
      const payload: ConditionPayload = { op: "LTE", value: amount, unit: "KRW", label: `${fmtMoney(amount)} 이하` }
      if (q) take(m.index + m[0].length, m.index + m[0].length + q[0].length)
      push({
        facet: "max_price",
        identity: "max_price",
        payload,
        pendingReason: q || modality === "RETRACT" ? null : `${fmtMoney(amount)}을 최대 금액으로 적용할까요?`,
        options: q ? undefined : [{ label: `${fmtMoney(amount)} 이하만 보기`, payload }],
        matched: m[0],
        defaultMode: "FILTER",
      })
    }
    each(/(\d+(?:\.\d+)?)\s*만\s*(?:(\d)\s*천\s*)?원?/, (m) => {
      const amount = Math.round(Number(m[1]) * 10000 + Number(m[2] ?? 0) * 1000)
      if (!amount) return false
      pushPrice(amount, m)
    })
    each(/(\d+)\s*천\s*원/, (m) => pushPrice(Number(m[1]) * 1000, m))
    each(/(\d{1,3}(?:,\d{3})+|\d{4,})\s*원/, (m) => pushPrice(Number(m[1].replace(/,/g, "")), m))

    // ── 거리 ──
    each(/(\d+(?:\.\d+)?)\s*(?:km|킬로|키로)(?:\s*(이내|이하|안쪽|까지))?/i, (m) => {
      const km = Number(m[1])
      push({
        facet: "distance_km",
        identity: "distance_km",
        payload: { op: "LTE", value: km, unit: "KM", label: `${km}km 이내` },
        pendingReason: ctx.hasSearchCenter ? null : "어디를 기준으로 거리를 잴까요? 지도에서 위치를 정하거나 지역을 알려주세요.",
        matched: m[0],
        defaultMode: "FILTER",
      })
    })

    // ── 지역 (긴 별칭 우선) ──
    const aliases = Object.entries(REGIONS)
      .flatMap(([code, r]) => r.aliases.map((a) => ({ code, alias: a, label: r.label })))
      .sort((a, b) => b.alias.length - a.alias.length)
    for (const a of aliases) {
      each(new RegExp(a.alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), (m) => {
        // 이미 같은 절에서 같은 지역을 잡았으면 구간만 소비
        if (values.some((v) => v.clauseIndex === clauseIndex && v.facet === "region" && v.payload.value === a.code)) return
        push({
          facet: "region",
          identity: "region",
          payload: { op: "EQ", value: a.code, reference: { regionCode: a.code }, label: a.label },
          pendingReason: null,
          matched: m[0],
          defaultMode: "FILTER",
        })
      })
    }
    each(/가까운|가까웠으면|가까우면|가까이|가까울수록|근처|주변|멀지\s*않은/, (m) => {
      if (values.some((v) => v.clauseIndex === clauseIndex && v.facet === "region")) return // "성수 근처" → 지역 조건으로 충분
      push({
        facet: "distance_km",
        identity: "distance_km",
        payload: { op: "PREFER_LOW", unit: "KM", label: "가까운 곳" },
        pendingReason: ctx.hasSearchCenter ? null : "어디에서 가까운 곳을 찾을까요? 지도에서 위치를 정하거나 지역을 알려주세요.",
        matched: m[0],
        defaultMode: "RANK",
      })
    })
    each(/거리/, (m) => {
      if (values.some((v) => v.clauseIndex === clauseIndex && v.facet === "distance_km")) return
      if (modality === "RETRACT") {
        push({ facet: "distance_km", identity: "distance_km", payload: { op: "PREFER_LOW", unit: "KM", label: "거리" }, pendingReason: null, matched: m[0], defaultMode: "RANK" })
        return
      }
      push({
        facet: "distance_km",
        identity: "distance_km",
        payload: { op: "LTE", unit: "KM", label: "거리" },
        pendingReason: "거리 기준을 알려주세요. 예: 3km 이내",
        options: [3, 5, 10].map((km) => ({ label: `${km}km 이내`, payload: { op: "LTE", value: km, unit: "KM", label: `${km}km 이내` } as ConditionPayload })),
        matched: m[0],
        defaultMode: "FILTER",
      })
    })

    // ── 종목 ──
    for (const [code, s] of Object.entries(SPORTS)) {
      for (const syn of [...s.synonyms].sort((a, b) => b.length - a.length)) {
        each(new RegExp(syn, "i"), (m) => {
          if (values.some((v) => v.clauseIndex === clauseIndex && v.facet === "sport" && v.payload.value === code)) return
          push({ facet: "sport", identity: "sport", payload: { op: "EQ", value: code, label: s.label }, pendingReason: null, matched: m[0], defaultMode: "FILTER" })
        })
      }
    }

    // ── 주차·설비·실내·시설 유형 ──
    each(/주차(?:장)?/, (m) => {
      push({ facet: "parking", identity: "parking", payload: { op: "HAS", value: true, label: "주차" }, pendingReason: null, matched: m[0], defaultMode: "RANK" })
    })
    for (const a of AMENITY_WORDS) {
      each(a.re, (m) => {
        push({
          facet: "amenity",
          identity: `amenity:${a.key}`,
          payload: { op: "HAS", value: a.key, label: AMENITY_LABELS[a.key] },
          pendingReason: null,
          matched: m[0],
          defaultMode: "RANK",
        })
      })
    }
    each(/실내/, (m) => push({ facet: "indoor", identity: "indoor", payload: { op: "EQ", value: true, label: "실내" }, pendingReason: null, matched: m[0], defaultMode: "RANK" }))
    each(/실외|야외/, (m) => push({ facet: "indoor", identity: "indoor", payload: { op: "EQ", value: false, label: "실외" }, pendingReason: null, matched: m[0], defaultMode: "RANK" }))
    each(/공공(?:시설)?|구립|시립/, (m) =>
      push({ facet: "ownership", identity: "ownership", payload: { op: "EQ", value: "PUBLIC", label: "공공시설" }, pendingReason: null, matched: m[0], defaultMode: "FILTER" }),
    )
    each(/사설|민간/, (m) =>
      push({ facet: "ownership", identity: "ownership", payload: { op: "EQ", value: "PRIVATE", label: "민간시설" }, pendingReason: null, matched: m[0], defaultMode: "FILTER" }),
    )
    each(/24\s*시간(?:\s*(?:운영|영업))?/, (m) =>
      push({ facet: "open_24h", identity: "open_24h", payload: { op: "EQ", value: true, label: "24시간 운영" }, pendingReason: null, matched: m[0], defaultMode: "FILTER" }),
    )
    each(/바로\s*예약|즉시\s*예약/, (m) =>
      push({ facet: "instant_booking", identity: "instant_booking", payload: { op: "EQ", value: true, label: "즉시 예약" }, pendingReason: null, matched: m[0], defaultMode: "FILTER" }),
    )

    // 남은 조각 → 판단기 입력
    let rest = ""
    for (let i = 0; i < clause.length; i++) rest += used.some((u) => i >= u.start && i < u.end) ? " " : clause[i]
    rest = rest.replace(/\s+/g, " ").trim()
    if (rest) fragments.push({ clauseIndex, text: rest, modality, emphasis })
  })

  return { parserVersion: PARSER_VERSION, maskedText, clauses, values, fragments }

  function dateValue(date: LocalDate, label: string, matched: string) {
    const far = diffDays(today, date) > 60
    return {
      facet: "date",
      identity: "date",
      payload: { op: "EQ", value: date, unit: "LOCAL_DATE", label } as ConditionPayload,
      pendingReason: far ? `${label}은(는) 60일 이후라 아직 예약을 열지 않았을 수 있어요. 이 날짜로 찾을까요?` : null,
      options: far ? [{ label, payload: { op: "EQ", value: date, unit: "LOCAL_DATE", label } as ConditionPayload }] : undefined,
      matched,
      defaultMode: "FILTER" as const,
    }
  }
  function partyValue(n: number, matched: string) {
    return {
      facet: "party_size",
      identity: "party_size",
      payload: { op: "GTE", value: n, unit: "PERSON", label: `${n}명` } as ConditionPayload,
      pendingReason: null,
      matched,
      defaultMode: "FILTER" as const,
    }
  }
}

function timePayload(from: string, to: string): ConditionPayload {
  return { op: "BETWEEN", value: { from, to }, unit: "LOCAL_TIME", label: `${from}~${to}` }
}
function hourPayload(h: number, min: number, suffix: string): ConditionPayload {
  const t = `${pad2(h)}:${pad2(min)}`
  if (/이후|부터|넘어서/.test(suffix)) return { ...timePayload(t, "24:00"), label: `${t} 이후` }
  if (/이전|전|까지/.test(suffix)) return { ...timePayload("00:00", t), label: `${t} 이전` }
  const endH = Math.min(24, h + 1)
  return { ...timePayload(t, `${pad2(endH)}:${pad2(min)}`), label: `${t} 시작` }
}


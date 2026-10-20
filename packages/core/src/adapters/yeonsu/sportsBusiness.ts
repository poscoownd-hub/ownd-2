// 인천광역시 연수구_체육시설업 현황 (data.go.kr 15065468, 제공: 인천광역시 연수구, 갱신 주기: 연간)
// 근거: https://www.data.go.kr/data/15065468/fileData.do (2026-10-05 확인)
//   파일: CSV, 열 = 연번, 업종, 상호, 시설주소(도로명), 시설전화번호. 좌표 없음.
//   자동 API: 공공데이터포털 활용 신청 후 승인 화면(Swagger)에 나오는 주소를 OWND_YEONSU_SPORTS_BUSINESS_API_URL로 주입한다.
//   주소·경로를 코드에서 추측하지 않는다. 요청 파라미터(page, perPage, returnType, serviceKey)는 포털 파일데이터 자동변환 API의
//   일반 규약이다. 아래 YEONSU_API_CONTRACT_VERIFIED에 이 데이터셋에서 실제 확인한 범위를 기록한다.
// 성격: 연간 신고·등록 현황. 현재 영업 여부·빈자리·예약 가능 여부가 아니다.

import { ExternalHttpError, requestJson, type FetchLike } from "../http/safeHttp.ts"
import { validateDataGoKrUrl } from "../../providers.ts"

export const YEONSU_SPORTS_BUSINESS_DATASET = {
  id: "15065468",
  title: "인천광역시 연수구_체육시설업 현황",
  pageUrl: "https://www.data.go.kr/data/15065468/fileData.do",
  columns: ["연번", "업종", "상호", "시설주소(도로명)", "시설전화번호"] as const,
}
/**
 * 자동 API 확인 범위(값은 출력하지 않고 봉투·필드 이름·건수만 기록):
 *   - 봉투·필드 이름 (2026-10-10, 실제 호출):
 *       HTTP 200, 봉투 = { currentCount, data[], matchCount, page, perPage, totalCount }, totalCount·matchCount 544
 *       행 필드 = 연번, 업종, 상호, 시설주소(도로명), 시설전화번호 — CSV 열 이름과 같다(아래 API_FIELD 앞쪽 이름)
 *   - 전량 수집 (2026-10-10, AWS CloudShell에서 배포된 수집기 실행):
 *       실제 API 6회 호출, 전체 544건, 해석 성공 544건·실패 0건, complete=true
 *       체육시설업 분류 543 입력 → 고유 외부 ID 542개(동일 내용 중복 1개 병합, 충돌 중복 0개)
 *       엄격 서버 배치 검증 통과 후 실제 반영 inserted 542 · updated 0 · unchanged 0 · markedMissing 0 · skipped 2
 *       동일 배치 재반영 inserted 0 · updated 0 · unchanged 542 · markedMissing 0 (사라짐 표시 없음)
 *       실제 HTTPS `/api/places?region=INCHEON_YEONSU&include=external&limit=1` 200, total 542
 *   한계: 최초 수집에서는 서버의 배치 내부 중복 검사(배치 검증)가 `inputs[98].externalId` 중복을 거부했다(우회하지 않았다).
 *       `dedupeInputs`로 동일 내용 중복을 병합하고, 내용이 충돌하면 `completeSnapshot=false`로 "사라짐" 표시를 막는다.
 */
export const YEONSU_API_CONTRACT_VERIFIED = { envelope: true, fieldNames: true, fullCollection: true } as const
export const YEONSU_API_ENVELOPE_KEYS = ["currentCount", "data", "matchCount", "page", "perPage", "totalCount"] as const

export interface SportsBusinessRow {
  seq: string
  businessType: string
  name: string
  address: string
  phone: string | null
}

/** CSV 바이트 → 문자열. UTF-8(BOM 포함)이 아니면 EUC-KR(CP949)로 해석 */
export function decodeCsv(bytes: Uint8Array): { text: string; encoding: "utf-8" | "euc-kr" } {
  try {
    const t = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    return { text: t.replace(/^﻿/, ""), encoding: "utf-8" }
  } catch {
    return { text: new TextDecoder("euc-kr").decode(bytes), encoding: "euc-kr" }
  }
}

/** RFC 4180 수준 CSV 파서(따옴표·이스케이프 따옴표·필드 안 줄바꿈·CRLF) */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let i = 0
  let quoted = false
  const s = text.replace(/^﻿/, "")
  while (i < s.length) {
    const c = s[i]!
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        quoted = false
        i++
        continue
      }
      field += c
      i++
      continue
    }
    if (c === '"' && field === "") {
      quoted = true
      i++
      continue
    }
    if (c === ",") {
      row.push(field)
      field = ""
      i++
      continue
    }
    if (c === "\r" || c === "\n") {
      row.push(field)
      field = ""
      if (row.some((x) => x.trim() !== "")) rows.push(row)
      row = []
      i += c === "\r" && s[i + 1] === "\n" ? 2 : 1
      continue
    }
    field += c
    i++
  }
  row.push(field)
  if (row.some((x) => x.trim() !== "")) rows.push(row)
  return rows
}

const clean = (v: string | undefined) => (v ?? "").replace(/\s+/g, " ").trim()

/** 열 이름으로 찾는다(순서가 바뀌어도 동작). 필수 열이 없으면 실패 — 형식이 바뀐 파일을 조용히 받아들이지 않는다 */
export function rowsFromCsv(text: string): { rows: SportsBusinessRow[]; skipped: Array<{ line: number; reason: string }>; header: string[] } {
  const table = parseCsv(text)
  if (!table.length) throw new ExternalHttpError("BAD_RESPONSE", "CSV가 비어 있어요")
  const header = table[0]!.map((h) => clean(h).replace(/\s/g, ""))
  const idx = (name: string) => header.findIndex((h) => h === name.replace(/\s/g, ""))
  const col = { seq: idx("연번"), type: idx("업종"), name: idx("상호"), address: idx("시설주소(도로명)"), phone: idx("시설전화번호") }
  const missing = Object.entries(col).filter(([k, v]) => v < 0 && k !== "seq" && k !== "phone").map(([k]) => k)
  if (missing.length) throw new ExternalHttpError("BAD_RESPONSE", `CSV 열이 예상과 달라요(없음: ${missing.join(", ")}). 기대 열: ${YEONSU_SPORTS_BUSINESS_DATASET.columns.join(", ")}`)
  const rows: SportsBusinessRow[] = []
  const skipped: Array<{ line: number; reason: string }> = []
  table.slice(1).forEach((r, i) => {
    const line = i + 2
    const name = clean(r[col.name])
    const businessType = clean(r[col.type])
    const address = clean(r[col.address])
    if (!name) return void skipped.push({ line, reason: "상호 누락" })
    if (!businessType) return void skipped.push({ line, reason: "업종 누락" })
    if (!address) return void skipped.push({ line, reason: "주소 누락" })
    const seq = col.seq >= 0 ? clean(r[col.seq]) : String(i + 1)
    const phone = col.phone >= 0 ? clean(r[col.phone]) || null : null
    rows.push({ seq, businessType, name, address, phone })
  })
  return { rows, skipped, header }
}

/** 외부 ID: 연번은 해마다 바뀔 수 있어 쓰지 않는다. 업종+상호+주소 정규화 값 */
export function businessExternalId(r: Pick<SportsBusinessRow, "businessType" | "name" | "address">): string {
  const n = (s: string) => s.replace(/\s+/g, "").replace(/[()（）]/g, "").toLowerCase()
  return `${n(r.businessType)}|${n(r.name)}|${n(r.address)}`
}

// ── 자동 API(승인된 주소가 있을 때만) ─────────────────────
// 실제 자동 API 행 필드는 CSV 열 이름과 같다(2026-10-10 확인). 뒤쪽 이름은 기존 대체 표기
export const API_FIELD = { seq: ["연번"], businessType: ["업종"], name: ["상호"], address: ["시설주소(도로명)", "시설주소"], phone: ["시설전화번호", "전화번호"] }
const KNOWN_API_FIELDS = new Set(Object.values(API_FIELD).flat())
function pick(o: Record<string, unknown>, names: string[]): string {
  for (const n of names) if (o[n] !== undefined && o[n] !== null) return clean(String(o[n]))
  return ""
}

export interface SportsBusinessApiResult {
  rows: SportsBusinessRow[]
  /** 받은 행 중 필수 필드(업종·상호·주소)를 해석하지 못한 수 */
  skipped: number
  pages: number
  calls: number
  /** 출처가 밝힌 전체 건수(totalCount, 없으면 matchCount) */
  total: number | null
  /** 받은 행(해석 성공+실패)이 전체 건수와 맞고 페이지 상한에 걸리지 않았는가 */
  complete: boolean
  /** 매핑에 없는 행 필드 이름(값 없음) — 응답 형식이 바뀌었는지 진단용 */
  unmappedFields: string[]
}

export async function fetchSportsBusinessApi(o: { url: string; serviceKey: string; fetchImpl?: FetchLike; perPage?: number; maxPages?: number; timeoutMs?: number }): Promise<SportsBusinessApiResult> {
  const v = validateDataGoKrUrl(o.url)
  if (!v.ok) throw new ExternalHttpError("NOT_CONFIGURED", `OWND_YEONSU_SPORTS_BUSINESS_API_URL: ${v.reason}`)
  const perPage = o.perPage ?? 100
  const maxPages = o.maxPages ?? 20
  const rows: SportsBusinessRow[] = []
  const unmapped = new Set<string>()
  let skipped = 0
  let calls = 0
  let total: number | null = null
  for (let page = 1; page <= maxPages; page++) {
    const u = new URL(o.url)
    u.searchParams.set("page", String(page))
    u.searchParams.set("perPage", String(perPage))
    u.searchParams.set("returnType", "JSON")
    u.searchParams.set("serviceKey", o.serviceKey)
    calls++
    const body = (await requestJson(u.toString(), { headers: { accept: "application/json" } }, { fetchImpl: o.fetchImpl, timeoutMs: o.timeoutMs, secrets: [o.serviceKey, encodeURIComponent(o.serviceKey)] })) as Record<string, unknown>
    const data = body && Array.isArray(body.data) ? (body.data as Array<Record<string, unknown>>) : null
    if (!data) throw new ExternalHttpError("BAD_RESPONSE", "자동 API 응답에 data 배열이 없어요(응답 형식 미확인)")
    const reported = Number(body.totalCount ?? body.matchCount ?? NaN)
    if (Number.isInteger(reported) && reported >= 0) total = reported
    if (page === 1 && !data.length && total !== null && total > 0) throw new ExternalHttpError("BAD_RESPONSE", `전체 ${total}건인데 첫 페이지 data가 비어 있어요`)
    for (const d of data) {
      if (!d || typeof d !== "object") {
        skipped++
        continue
      }
      for (const k of Object.keys(d)) if (!KNOWN_API_FIELDS.has(k) && k.length <= 40) unmapped.add(k)
      const r = { seq: pick(d, API_FIELD.seq), businessType: pick(d, API_FIELD.businessType), name: pick(d, API_FIELD.name), address: pick(d, API_FIELD.address), phone: pick(d, API_FIELD.phone) || null }
      if (!r.name || !r.businessType || !r.address) skipped++
      else rows.push(r)
    }
    const received = rows.length + skipped
    const done = total !== null ? received >= total : data.length < perPage
    if (done || !data.length) {
      const complete = total !== null ? received === total : data.length < perPage
      return { rows, skipped, pages: page, calls, total, complete, unmappedFields: [...unmapped].sort() }
    }
  }
  // 페이지 상한 도달 → 전체 목록이 아니다
  return { rows, skipped, pages: maxPages, calls, total, complete: false, unmappedFields: [...unmapped].sort() }
}

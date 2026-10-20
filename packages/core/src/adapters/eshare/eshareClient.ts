// 공유누리 Open API HTTP 어댑터.
// 근거: https://www.eshare.go.kr/OpenApi/Info/list.do 의 서비스 상세 페이지(2026-10-05 확인)
//   목록  GET https://www.eshare.go.kr/eshare-openapi/rsrc/list/{apikey}            (전체, rsrcClsCd 선택)     1,000건/일
//         GET .../rsrc/list/010500/{apikey}  체육시설 · .../010700 주차장 · .../040000 교육·강좌               각 1,000건/일
//         요청: pageNo, numOfRows(1~100), ctpvCd(시도), sggCd(시군구), updBgngYmd, updEndYmd
//         응답 항목: rsrcNo, rsrcNm, zip, addr, daddr, lot(경도), lat(위도), instUrlAddr, imgFileUrlAddr
//   상세  .../rsrc/detail/{apikey}  요청 rsrcNoList(Array)                                                      5,000건/일
//   분류  .../rsrc/class/list/{apikey}   기관 .../agency/list/{apikey}                                         각 1,000건/일
// 실제 호출로 확인(2026-10-15, 승인된 키):
//   ① 모든 API는 POST + JSON 본문(application/json). GET은 키·경로가 맞아도 400 {"resultCode":"INVALID REQUEST"}.
//      요청 값(pageNo·numOfRows·ctpvCd·sggCd 등)은 쿼리가 아니라 본문으로 보내야 반영된다(쿼리는 무시돼 기본 10건).
//   ② 응답 봉투: {"resultCode":"OK","resultMsg":"정상","resultCount":N,"data":[...]}. 상세도 같은 봉투, 요청 본문 {"rsrcNoList":[...]}.
//   ③ 연수구 체육시설: ctpvCd "28" + sggCd "185" → resultCount 29.
// 미확인: 한 번에 보낼 수 있는 rsrcNoList 개수(보수적으로 20).
//   → 봉투는 여러 형태를 받아 들이되(아래 extractRows) 모르면 BAD_RESPONSE로 실패시킨다(빈 결과로 둔갑 금지).
// usePsblYn(사용가능여부)은 기관이 자원에 붙인 표시값이다. 실시간 빈 슬롯으로 해석하지 않는다.

import { CallBudget, ExternalHttpError, requestJson, type FetchLike, type HttpOptions } from "../http/safeHttp.ts"

export const ESHARE_BASE = "https://www.eshare.go.kr/eshare-openapi"
export const ESHARE_DETAIL_CONTRACT_VERIFIED = true
export const ESHARE_CLASS = { ALL: null, SPORTS: "010500", PARKING: "010700", EDUCATION: "040000" } as const
export type EshareListClass = keyof typeof ESHARE_CLASS

export interface EshareListItem {
  rsrcNo: string
  rsrcNm: string
  zip: string | null
  addr: string | null
  daddr: string | null
  lot: number | null
  lat: number | null
  instUrlAddr: string | null
  imgFileUrlAddr: string | null
  /** 전체 목록(ALL)에서 받은 경우 요청한 분류 */
  requestedClass: string | null
}
export interface EshareDetail {
  rsrcNo: string
  rsrcNm: string | null
  rsrcClsCd: string | null
  rsrcClsNm: string | null
  rsrcInstCd: string | null
  rsrcInstNm: string | null
  linkRsrcYn: string | null
  usePsblYn: string | null
  freeYn: string | null
  rsrcIntr: string | null
  usePrpse: string | null
  atpn: string | null
  addr: string | null
  daddr: string | null
  lot: number | null
  lat: number | null
  updYmd: string | null
  delYn: string | null
  rsrcAprvYn: string | null
  instUrlAddr: string | null
  dtlUrlAddr: string | null
  rsvtNdlsYn: string | null
  lcInsttNm: string | null
  amt1: number | null
  amt2: number | null
  inqTag: string | null
}
export interface EshareClass {
  rsrcClsCd: string
  rsrcClsNm: string
  upRsrcClsCd: string | null
  useYn: string | null
}
export interface EshareAgency {
  instCd: string
  allInstNm: string | null
  lowInstNm: string | null
  upInstCd: string | null
  ablYn: string | null
}

// ── 응답 해석(봉투 미확인 → 알려진 형태들을 받아 들이고, 모르면 실패) ─────────
const ROW_KEYS = ["data", "list", "items", "item", "rows", "result", "resultList", "rsrcList"]
const TOTAL_KEYS = ["resultCount", "totalCount", "totCnt", "totalCnt", "total", "matchCount", "count"]

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v)
}

/** 배열과 총건수를 찾는다. 반환 null = 형태를 알 수 없음 */
export function extractRows(body: unknown, depth = 0): { rows: unknown[]; total: number | null } | null {
  if (Array.isArray(body)) return { rows: body, total: null }
  if (!isObj(body) || depth > 4) return null
  let total: number | null = null
  for (const k of TOTAL_KEYS) {
    const v = body[k]
    if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v))) {
      total = Number(v)
      break
    }
  }
  for (const k of ROW_KEYS) {
    const v = body[k]
    if (Array.isArray(v)) return { rows: v, total }
    if (isObj(v)) {
      // { item: {...} } 단건 또는 한 단계 더 감싼 형태
      const inner = extractRows(v, depth + 1)
      if (inner) return { rows: inner.rows, total: inner.total ?? total }
      if (k === "item") return { rows: [v], total }
    }
  }
  for (const k of ["response", "body", "header"]) {
    if (isObj(body[k])) {
      const inner = extractRows(body[k], depth + 1)
      if (inner) return { rows: inner.rows, total: inner.total ?? total }
    }
  }
  // 빈 결과: 총건수 0만 있는 경우
  if (total === 0) return { rows: [], total: 0 }
  return null
}

/** 오류 봉투(resultCode/resultMsg 등)가 성공 코드가 아니면 실패 */
function assertNotErrorEnvelope(body: unknown) {
  if (!isObj(body)) return
  const holder = isObj(body.header) ? body.header : isObj(body.response) && isObj((body.response as Record<string, unknown>).header) ? ((body.response as Record<string, unknown>).header as Record<string, unknown>) : body
  const code = holder.resultCode ?? holder.code ?? holder.status
  const msg = holder.resultMsg ?? holder.message ?? holder.msg
  if (code !== undefined && code !== null && !["00", "0", "200", "OK", "SUCCESS", 200, 0].includes(code as string | number)) {
    throw new ExternalHttpError("BAD_RESPONSE", `공유누리 오류 응답: ${String(code)} ${String(msg ?? "")}`.trim())
  }
}

const str = (v: unknown): string | null => (v === undefined || v === null || String(v).trim() === "" ? null : String(v).trim())
const num = (v: unknown): number | null => {
  const s = str(v)
  if (s === null) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

export function toListItem(raw: unknown, requestedClass: string | null): EshareListItem | null {
  if (!isObj(raw)) return null
  const rsrcNo = str(raw.rsrcNo)
  const rsrcNm = str(raw.rsrcNm)
  if (!rsrcNo || !rsrcNm) return null
  return {
    rsrcNo,
    rsrcNm,
    zip: str(raw.zip),
    addr: str(raw.addr),
    daddr: str(raw.daddr),
    lot: num(raw.lot),
    lat: num(raw.lat),
    instUrlAddr: str(raw.instUrlAddr),
    imgFileUrlAddr: str(raw.imgFileUrlAddr),
    requestedClass: str(raw.rsrcClsCd) ?? requestedClass,
  }
}
export function toDetail(raw: unknown): EshareDetail | null {
  if (!isObj(raw)) return null
  const rsrcNo = str(raw.rsrcNo)
  if (!rsrcNo) return null
  const keys = ["rsrcNm", "rsrcClsCd", "rsrcClsNm", "rsrcInstCd", "rsrcInstNm", "linkRsrcYn", "usePsblYn", "freeYn", "rsrcIntr", "usePrpse", "atpn", "addr", "daddr", "updYmd", "delYn", "rsrcAprvYn", "instUrlAddr", "dtlUrlAddr", "rsvtNdlsYn", "lcInsttNm", "inqTag"] as const
  const out: Record<string, unknown> = { rsrcNo }
  for (const k of keys) out[k] = str(raw[k])
  out.lot = num(raw.lot)
  out.lat = num(raw.lat)
  out.amt1 = num(raw.amt1)
  out.amt2 = num(raw.amt2)
  return out as unknown as EshareDetail
}

// ── 클라이언트 ─────────────────────────────────────────
export interface EshareKeys {
  sportsList: string | null
  parkingList: string | null
  educationList: string | null
  resourceList: string | null
  resourceDetail: string | null
  classification: string | null
  agency: string | null
}

export interface EshareClientOptions extends Omit<HttpOptions, "budget" | "secrets"> {
  keys: EshareKeys
  fetchImpl?: FetchLike
  /** 이번 실행의 목록 호출 상한(기본 200 — 일일 1,000건 중 일부만 사용) */
  listBudget?: number
  detailBudget?: number
  pageSize?: number
  /** 페이지 상한(무한 루프 방지) */
  maxPages?: number
  /** 상세 요청 묶음 크기(공식 상한 미확인 → 보수적으로 20) */
  detailBatch?: number
}

export class EshareClient {
  readonly o: EshareClientOptions
  readonly listBudget: CallBudget
  readonly detailBudget: CallBudget
  constructor(o: EshareClientOptions) {
    this.o = o
    this.listBudget = new CallBudget(o.listBudget ?? 200)
    this.detailBudget = new CallBudget(o.detailBudget ?? 200)
  }
  private secrets() {
    return Object.values(this.o.keys)
  }
  private http(budget: CallBudget): HttpOptions {
    return { ...this.o, budget, secrets: this.secrets() }
  }
  get calls() {
    return this.listBudget.used + this.detailBudget.used
  }

  private keyFor(cls: EshareListClass): string {
    const k = cls === "SPORTS" ? this.o.keys.sportsList : cls === "PARKING" ? this.o.keys.parkingList : cls === "EDUCATION" ? this.o.keys.educationList : this.o.keys.resourceList
    if (!k) throw new ExternalHttpError("NOT_CONFIGURED", `공유누리 ${cls} 목록 키가 설정되지 않았어요`)
    return k
  }

  listUrl(cls: EshareListClass): string {
    const key = encodeURIComponent(this.keyFor(cls))
    const code = ESHARE_CLASS[cls]
    return code ? `${ESHARE_BASE}/rsrc/list/${code}/${key}` : `${ESHARE_BASE}/rsrc/list/${key}`
  }

  /** 공유누리는 POST + JSON 본문만 받는다(GET은 400 INVALID REQUEST) */
  private post(url: string, q: Record<string, unknown>, budget: CallBudget): Promise<unknown> {
    const body: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") body[k] = v
    return requestJson(url, { method: "POST", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify(body) }, this.http(budget))
  }

  /** 지역·분류 목록 전체 페이지를 돈다. 총건수가 없으면 빈 페이지 또는 페이지 크기 미만에서 멈춘다 */
  async listAll(cls: EshareListClass, region: { ctpvCd: string; sggCd: string }, opts: { updBgngYmd?: string; updEndYmd?: string; rsrcClsCd?: string } = {}): Promise<{ items: EshareListItem[]; skipped: number; pages: number; complete: boolean }> {
    const size = Math.min(100, Math.max(1, this.o.pageSize ?? 100))
    const maxPages = this.o.maxPages ?? 50
    const items: EshareListItem[] = []
    let skipped = 0
    let pages = 0
    let total: number | null = null
    for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
      const body = await this.post(this.listUrl(cls), { pageNo, numOfRows: size, ...region, ...opts }, this.listBudget)
      assertNotErrorEnvelope(body)
      const ex = extractRows(body)
      if (!ex) throw new ExternalHttpError("BAD_RESPONSE", "공유누리 목록 응답 형태를 알 수 없어요(응답 봉투 미확인) — 실제 응답으로 extractRows를 확인해야 해요")
      pages++
      total = ex.total ?? total
      for (const r of ex.rows) {
        const it = toListItem(r, ESHARE_CLASS[cls] ?? opts.rsrcClsCd ?? null)
        if (it) items.push(it)
        else skipped++
      }
      const seen = items.length + skipped
      if (ex.rows.length === 0 || ex.rows.length < size || (total !== null && seen >= total)) return { items, skipped, pages, complete: true }
    }
    return { items, skipped, pages, complete: false }
  }

  /** 상세(묶음). JSON 본문 POST {rsrcNoList} (실제 호출로 확인) */
  async details(rsrcNos: string[]): Promise<{ details: EshareDetail[]; failed: string[] }> {
    const key = this.o.keys.resourceDetail
    if (!key) throw new ExternalHttpError("NOT_CONFIGURED", "공유누리 자원 상세 키가 설정되지 않았어요")
    const batch = Math.max(1, this.o.detailBatch ?? 20)
    const details: EshareDetail[] = []
    const failed: string[] = []
    for (let i = 0; i < rsrcNos.length; i += batch) {
      const chunk = rsrcNos.slice(i, i + batch)
      try {
        const body = await this.post(`${ESHARE_BASE}/rsrc/detail/${encodeURIComponent(key)}`, { rsrcNoList: chunk }, this.detailBudget)
        assertNotErrorEnvelope(body)
        const ex = extractRows(body) ?? (isObj(body) && body.rsrcNo ? { rows: [body], total: 1 } : null)
        if (!ex) throw new ExternalHttpError("BAD_RESPONSE", "공유누리 상세 응답 형태를 알 수 없어요")
        const got = new Set<string>()
        for (const r of ex.rows) {
          const d = toDetail(r)
          if (d) {
            details.push(d)
            got.add(d.rsrcNo)
          }
        }
        for (const n of chunk) if (!got.has(n)) failed.push(n)
      } catch (e) {
        if (e instanceof ExternalHttpError && (e.code === "BUDGET_EXCEEDED" || e.code === "NOT_CONFIGURED")) throw e
        failed.push(...chunk)
      }
    }
    return { details, failed }
  }

  async classes(): Promise<EshareClass[]> {
    const key = this.o.keys.classification
    if (!key) throw new ExternalHttpError("NOT_CONFIGURED", "공유누리 자원분류 키가 설정되지 않았어요")
    const out: EshareClass[] = []
    for (let pageNo = 1; pageNo <= 20; pageNo++) {
      const body = await this.post(`${ESHARE_BASE}/rsrc/class/list/${encodeURIComponent(key)}`, { pageNo, numOfRows: 100 }, this.listBudget)
      assertNotErrorEnvelope(body)
      const ex = extractRows(body)
      if (!ex) throw new ExternalHttpError("BAD_RESPONSE", "공유누리 분류 응답 형태를 알 수 없어요")
      for (const r of ex.rows) if (isObj(r) && str(r.rsrcClsCd)) out.push({ rsrcClsCd: str(r.rsrcClsCd)!, rsrcClsNm: str(r.rsrcClsNm) ?? "", upRsrcClsCd: str(r.upRsrcClsCd), useYn: str(r.useYn) })
      if (ex.rows.length < 100 || (ex.total !== null && out.length >= ex.total)) break
    }
    return out
  }

  async agencies(maxPages = 5): Promise<EshareAgency[]> {
    const key = this.o.keys.agency
    if (!key) throw new ExternalHttpError("NOT_CONFIGURED", "공유누리 관리기관 키가 설정되지 않았어요")
    const out: EshareAgency[] = []
    for (let pageNo = 1; pageNo <= maxPages; pageNo++) {
      const body = await this.post(`${ESHARE_BASE}/agency/list/${encodeURIComponent(key)}`, { pageNo, numOfRows: 100 }, this.listBudget)
      assertNotErrorEnvelope(body)
      const ex = extractRows(body)
      if (!ex) throw new ExternalHttpError("BAD_RESPONSE", "공유누리 기관 응답 형태를 알 수 없어요")
      for (const r of ex.rows) if (isObj(r) && str(r.instCd)) out.push({ instCd: str(r.instCd)!, allInstNm: str(r.allInstNm), lowInstNm: str(r.lowInstNm), upInstCd: str(r.upInstCd), ablYn: str(r.ablYn) })
      if (ex.rows.length < 100) break
    }
    return out
  }
}

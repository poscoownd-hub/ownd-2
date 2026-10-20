// 공공·민간 외부 스포츠 자원 서비스(v3, 연수구 1차).
// - 수집: 공유누리(체육시설·주차장·운동 강좌·전체 자원 중 스포츠 공간) / 연수구 체육시설업 현황(CSV·자동 API)
// - 저장: external_listings 멱등 upsert((source, externalId) 유일). 내용이 같으면 확인 시각만 갱신.
// - 자체 재고 보호: facilities/spaces/slots/slotPrices는 읽기만 한다. 중복 의심은 merge 후보로만 기록한다.
// - 조회: 소비자 통합 검색(오운디 자체 시설 + 외부 자원), 외부 상세(예약 경로·신선도·주변 주차장·관련 강좌).

import { createHash } from "node:crypto"
import type { Facility, GeoPoint, IsoUtc } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import type {
  ConnectionLevel,
  Eligibility,
  ExternalListing,
  ExternalPlaceDetailRes,
  ExternalSource,
  ExternalSyncRun,
  ListingKind,
  PlaceSummary,
  PlacesRes,
} from "../contract/publicSports.ts"
import { REGIONS, REGION_LEGAL_CODES, SPORTS } from "../contract/taxonomy.ts"
import { haversineKm } from "../domain/ranking.ts"
import { channelById, channelForAgency, channelView, safeExternalUrl, BOOKING_CHANNELS, ALLOWED_EXTERNAL_HOSTS } from "../domain/bookingChannels.ts"
import { classifyBusiness, classifyProgram, classifySpace } from "../domain/sportsClassifier.ts"
import type { EshareClient, EshareDetail, EshareListClass, EshareListItem } from "../adapters/eshare/eshareClient.ts"
import { ExternalHttpError } from "../adapters/http/safeHttp.ts"
import { businessExternalId, type SportsBusinessRow } from "../adapters/yeonsu/sportsBusiness.ts"
import type { AddressGeocoder } from "../adapters/kakao/kakaoLocal.ts"
import type { Store } from "../ports/repository.ts"
import { listFacilities } from "./facilities.ts"
import { type Ctx, nowIso } from "./context.ts"

export const SOURCE_LABEL: Record<ExternalSource, string> = {
  ESHARE: "공유누리(행정안전부)",
  YEONSU_SPORTS_BUSINESS_CSV: "연수구 체육시설업 현황(공공데이터포털 파일)",
  YEONSU_SPORTS_BUSINESS_API: "연수구 체육시설업 현황(공공데이터포털 자동 API)",
  AGENCY_REGISTRY: "기관 공식 예약 경로",
}
/** 확인 시각 기준 신선도: 공유누리 30일, 연간 등록 현황은 기준일 400일 */
const FRESH_DAYS = 30
const ANNUAL_FRESH_DAYS = 400

/** 수집 결과 1건(저장 전) */
export type ListingInput = Omit<ExternalListing, "listingId" | "fetchedAt" | "status" | "contentHash" | "mergeState" | "mergeCandidateFacilityIds" | "linkedFacilityId" | "createdAt" | "updatedAt">

const EMPTY_ELIGIBILITY: Eligibility = { residency: null, qualification: null, capacity: null, free: null, feeText: null }

/** 내용 해시: 확인 시각·상태 등 매번 바뀌는 값은 빼고, 출처가 준 내용만 */
export function contentHash(i: ListingInput): string {
  const { extra, ...rest } = i
  const stableExtra = Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "scopes").sort(([a], [b]) => a.localeCompare(b)))
  const ordered = Object.fromEntries(Object.entries({ ...rest, extra: stableExtra }).sort(([a], [b]) => a.localeCompare(b)))
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex").slice(0, 32)
}

const normName = (s: string) => s.replace(/\s+/g, "").replace(/[()（）\[\]·.,\-_]/g, "").replace(/(주식회사|\(주\)|㈜)/g, "").toLowerCase()
const normAddr = (s: string | null) => (s ?? "").replace(/\s+/g, "").replace(/(인천광역시|인천시|인천)/g, "").toLowerCase()

/** 자체 시설과 같은 곳일 가능성(이름+좌표 300m 또는 이름+주소). 덮어쓰지 않고 후보만 */
function mergeCandidates(input: ListingInput, own: Facility[]): string[] {
  if (input.kind !== "FACILITY") return []
  const n = normName(input.name)
  if (n.length < 2) return []
  return own
    .filter((f) => {
      const fn = normName(f.name)
      const nameMatch = fn === n || (fn.length >= 3 && (fn.includes(n) || n.includes(fn)))
      if (!nameMatch) return false
      if (input.location && f.location) return haversineKm(input.location, f.location) <= 0.3
      return !!input.address && normAddr(input.address) !== "" && normAddr(input.address) === normAddr(f.address)
    })
    .map((f) => f.facilityId)
    .sort()
}

export interface UpsertSummary {
  inserted: number
  updated: number
  unchanged: number
  markedMissing: number
}

/**
 * 멱등 upsert. scope: 이번 수집 범위 이름. completeSnapshot=true면 같은 출처·범위에서 이번에 안 보인 항목을
 * 삭제하지 않고 MISSING_FROM_SOURCE로 표시한다(다른 범위에서 보인 항목은 건드리지 않는다).
 */
export async function upsertListings(ctx: Ctx, source: ExternalSource, scope: string, inputs: ListingInput[], opts: { completeSnapshot: boolean }): Promise<UpsertSummary> {
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const own = await s.find("facilities", { status: "ACTIVE" })
    const existing = await s.find("externalListings", { source })
    const byExt = new Map(existing.map((l) => [l.externalId, l]))
    const seen = new Set<string>()
    const sum: UpsertSummary = { inserted: 0, updated: 0, unchanged: 0, markedMissing: 0 }
    for (const raw of inputs) {
      if (seen.has(raw.externalId)) continue // 같은 실행 안 중복 행은 첫 행만
      seen.add(raw.externalId)
      const prev = byExt.get(raw.externalId)
      const scopes = [...new Set([...(((prev?.extra.scopes as string) ?? "").split(",").filter(Boolean)), scope])].sort().join(",")
      const input: ListingInput = { ...raw, extra: { ...raw.extra, scopes } }
      const hash = contentHash(input)
      const candidates = mergeCandidates(input, own)
      if (!prev) {
        await s.insert("externalListings", {
          ...input,
          listingId: newId("externalListing"),
          fetchedAt: at,
          status: "ACTIVE",
          contentHash: hash,
          mergeState: candidates.length ? "CANDIDATE" : "UNREVIEWED",
          mergeCandidateFacilityIds: candidates,
          linkedFacilityId: null,
          createdAt: at,
          updatedAt: at,
        })
        sum.inserted++
        continue
      }
      // 사람이 정한 병합 판단(LINKED/DISTINCT)은 유지한다
      const keepMerge = prev.mergeState === "LINKED" || prev.mergeState === "DISTINCT"
      const mergePatch = keepMerge ? {} : { mergeState: (candidates.length ? "CANDIDATE" : "UNREVIEWED") as ExternalListing["mergeState"], mergeCandidateFacilityIds: candidates }
      if (prev.contentHash === hash && prev.status === "ACTIVE" && prev.extra.scopes === scopes) {
        await s.update("externalListings", { listingId: prev.listingId }, { fetchedAt: at, ...mergePatch })
        sum.unchanged++
      } else {
        // 지오코딩으로 채운 좌표는 출처에 좌표가 없고 주소가 그대로일 때만 유지한다(출처·시각 근거도 함께). 주소가 바뀌면 다시 MISSING
        const geocodedSame = !input.location && prev.coordinateStatus === "GEOCODED" && geocodedFrom(prev) === input.address
        const keepGeo = geocodedSame ? { location: prev.location, coordinateStatus: "GEOCODED" as const, extra: { ...input.extra, ...geocodeProvenance(prev) } } : {}
        await s.update("externalListings", { listingId: prev.listingId }, { ...input, ...keepGeo, contentHash: hash, status: "ACTIVE", fetchedAt: at, updatedAt: at, ...mergePatch })
        sum.updated++
      }
    }
    if (opts.completeSnapshot) {
      for (const l of existing) {
        if (seen.has(l.externalId) || l.status !== "ACTIVE") continue
        const scopes = String(l.extra.scopes ?? "").split(",").filter(Boolean)
        if (!scopes.includes(scope)) continue
        const rest = scopes.filter((x) => x !== scope)
        await s.update("externalListings", { listingId: l.listingId }, rest.length ? { extra: { ...l.extra, scopes: rest.join(",") }, updatedAt: at } : { status: "MISSING_FROM_SOURCE", extra: { ...l.extra, scopes: "" }, updatedAt: at })
        if (!rest.length) sum.markedMissing++
      }
    }
    return sum
  })
}

async function recordRun(ctx: Ctx, run: ExternalSyncRun) {
  await ctx.repo.tx(async (s) => s.insert("externalSyncRuns", run), { derived: false })
}

// ── 수집(외부 호출·분류, DB 없음)과 반영(upsert, DB)의 분리 ─────
// 클라우드 RDS는 비공개 VPC(NAT 없음)라 Lambda가 외부 API를 부를 수 없다. Mac이 수집해 배치를 만들고,
// 비공개 Lambda 작업(server/src/privateOps.ts "external-import")이 validateExternalBatch로 다시 검증한 뒤 반영한다.
// 로컬 CLI·테스트는 같은 배치를 같은 프로세스에서 applyExternalBatch로 반영한다.

/** 수집 대상 출처(AGENCY_REGISTRY는 코드 고정이라 수집하지 않는다) */
export type ImportableSource = Exclude<ExternalSource, "AGENCY_REGISTRY">
const IMPORTABLE_SOURCES: readonly ImportableSource[] = ["ESHARE", "YEONSU_SPORTS_BUSINESS_CSV", "YEONSU_SPORTS_BUSINESS_API"]
/** 출처별 upsert 추적 범위 */
const BATCH_SCOPES: Record<ImportableSource, readonly string[]> = {
  ESHARE: ["sports", "parking", "education", "resources"],
  YEONSU_SPORTS_BUSINESS_CSV: ["csv"],
  YEONSU_SPORTS_BUSINESS_API: ["api"],
}

/** 수집 1회 결과. 반영 전이라 inserted/updated 등은 없다 */
export interface ExternalBatch {
  source: ImportableSource
  /** upsert 추적 범위(completeSnapshot이면 이 범위에서 안 보인 항목만 '사라짐' 표시) */
  scope: string
  completeSnapshot: boolean
  inputs: ListingInput[]
  run: Pick<ExternalSyncRun, "scope" | "startedAt" | "status" | "fetched" | "skipped" | "apiCalls" | "error" | "notes">
}

type Now = () => IsoUtc

function startBatch(now: Now, source: ImportableSource, scope: string, runScope = scope): ExternalBatch {
  return { source, scope, completeSnapshot: false, inputs: [], run: { scope: runScope, startedAt: now(), status: "SUCCEEDED", fetched: 0, skipped: 0, apiCalls: 0, error: null, notes: [] } }
}

/** 배치 반영: 성공·부분 성공만 upsert하고, 실패·미설정은 실행 기록만 남긴다(기존 항목을 '사라짐'으로 만들지 않음) */
export async function applyExternalBatch(ctx: Ctx, batch: ExternalBatch): Promise<ExternalSyncRun> {
  const run: ExternalSyncRun = { runId: newId("externalSyncRun"), source: batch.source, ...batch.run, notes: [...batch.run.notes], finishedAt: null, inserted: 0, updated: 0, unchanged: 0, markedMissing: 0 }
  if (run.status === "SUCCEEDED" || run.status === "PARTIAL") {
    // 서버 쪽 방어: 원본을 받았는데(fetched>0) 반영할 항목이 0이면 해석·분류 실패로 보고 '사라짐' 표시를 하지 않는다.
    // 출처가 0건이라고 밝힌 빈 목록(fetched=0)은 정상 전체 스냅샷이다. 완전성 판단은 수집기(completeSnapshot)가 한다
    const complete = batch.completeSnapshot && !(batch.inputs.length === 0 && run.fetched > 0)
    if (batch.completeSnapshot && !complete) run.notes.push("원본을 받았지만 반영할 항목이 없어요 — 출처에서 사라짐 표시 생략")
    const sum = await upsertListings(ctx, batch.source, batch.scope, batch.inputs, { completeSnapshot: complete })
    Object.assign(run, sum)
  }
  run.finishedAt = nowIso(ctx)
  await recordRun(ctx, run)
  return run
}

/** 비공개 반영 경로의 배치 상한(공유누리 지역 1곳·체육시설업 파일 1개를 충분히 담는 크기) */
export const EXTERNAL_BATCH_MAX_INPUTS = 3000

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const isIso = (v: unknown): v is string => typeof v === "string" && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v))
const CONTROL = /[\u0000-\u001f\u007f]/

/**
 * 외부에서 받은 배치를 서버가 다시 검증한다(Mac 수집기를 믿지 않음). 한 항목이라도 틀리면 배치 전체를 거절한다 —
 * 일부만 버리면 완전 스냅샷 반영에서 버린 항목이 '사라짐'으로 잘못 표시된다.
 */
export function validateExternalBatch(raw: unknown): ExternalBatch {
  const fail = (where: string, why: string): never => {
    throw new OwndError("VALIDATION_FAILED", `외부 자료 배치가 올바르지 않아요: ${where} — ${why}`, { where })
  }
  const str = (v: unknown, where: string, max: number, nullable: boolean): string | null => {
    if (v === null && nullable) return null
    if (typeof v !== "string" || (!nullable && !v.length) || v.length > max || CONTROL.test(v.replace(/[\r\n\t]/g, ""))) return fail(where, nullable ? `null 또는 ${max}자 이하 문자열` : `1~${max}자 문자열`)
    return v
  }
  const count = (v: unknown, where: string): number => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000 ? (v as number) : fail(where, "0 이상 정수"))
  const url = (v: unknown, where: string): string | null => {
    if (v === null) return null
    const s = str(v, where, 2000, false)!
    return safeExternalUrl(s) === s ? s : fail(where, "허용 목록 밖이거나 정규화되지 않은 외부 URL")
  }
  if (!isObj(raw)) return fail("batch", "객체 필요")
  const source = raw.source as ImportableSource
  if (!IMPORTABLE_SOURCES.includes(source)) return fail("source", IMPORTABLE_SOURCES.join("|"))
  const scope = raw.scope as string
  if (!BATCH_SCOPES[source].includes(scope)) return fail("scope", BATCH_SCOPES[source].join("|"))
  if (typeof raw.completeSnapshot !== "boolean") return fail("completeSnapshot", "boolean")
  if (!Array.isArray(raw.inputs) || raw.inputs.length > EXTERNAL_BATCH_MAX_INPUTS) return fail("inputs", `${EXTERNAL_BATCH_MAX_INPUTS}개 이하 배열`)
  const r = raw.run
  if (!isObj(r)) return fail("run", "객체 필요")
  const status = r.status as ExternalSyncRun["status"]
  if (!["SUCCEEDED", "PARTIAL", "FAILED", "NOT_CONFIGURED"].includes(status)) return fail("run.status", "SUCCEEDED|PARTIAL|FAILED|NOT_CONFIGURED")
  if (!isIso(r.startedAt)) return fail("run.startedAt", "ISO 시각")
  if (!Array.isArray(r.notes) || r.notes.length > 20) return fail("run.notes", "20개 이하 배열")
  const run: ExternalBatch["run"] = {
    scope: str(r.scope, "run.scope", 120, false)!,
    startedAt: r.startedAt,
    status,
    fetched: count(r.fetched, "run.fetched"),
    skipped: count(r.skipped, "run.skipped"),
    apiCalls: count(r.apiCalls, "run.apiCalls"),
    error: str(r.error, "run.error", 500, true),
    notes: r.notes.map((n, i) => str(n, `run.notes[${i}]`, 300, false)!),
  }
  if (run.scope !== scope && !(scope === "csv" && run.scope.startsWith("csv:"))) fail("run.scope", "배치 범위와 같아야 함(csv는 csv:<파일명>)")
  if ((status === "FAILED" || status === "NOT_CONFIGURED") && raw.inputs.length) fail("inputs", "실패·미설정 실행에는 항목을 넣지 않음")
  const seen = new Set<string>()
  const inputs = raw.inputs.map((x, i): ListingInput => {
    const at = `inputs[${i}]`
    if (!isObj(x)) return fail(at, "객체 필요")
    if (x.source !== source) fail(`${at}.source`, "배치 출처와 같아야 함")
    const externalId = str(x.externalId, `${at}.externalId`, 200, false)!
    if (seen.has(externalId)) fail(`${at}.externalId`, "배치 안 중복")
    seen.add(externalId)
    const kind = x.kind as ListingKind
    if (!["FACILITY", "PROGRAM", "PARKING"].includes(kind)) fail(`${at}.kind`, "FACILITY|PROGRAM|PARKING")
    if (!Array.isArray(x.sportCodes) || x.sportCodes.length > 20 || x.sportCodes.some((c) => typeof c !== "string" || !SPORTS[c])) fail(`${at}.sportCodes`, "taxonomy SPORTS 코드 배열")
    const regionCode = str(x.regionCode, `${at}.regionCode`, 60, true)
    if (regionCode !== null && !REGIONS[regionCode]) fail(`${at}.regionCode`, "taxonomy REGIONS 키")
    let location: GeoPoint | null = null
    if (x.location !== null) {
      const g = x.location as GeoPoint
      if (!isObj(g) || typeof g.lat !== "number" || typeof g.lng !== "number" || Math.abs(g.lat) > 90 || Math.abs(g.lng) > 180) fail(`${at}.location`, "null 또는 {lat, lng}")
      location = { lat: g.lat, lng: g.lng }
    }
    // 지오코딩은 서버 저장 허용이 확인되지 않아(PUBLIC_SPORTS.md) 배치로 받지 않는다
    const coordinateStatus = location ? "SOURCE" : "MISSING"
    if (x.coordinateStatus !== coordinateStatus) fail(`${at}.coordinateStatus`, location ? "좌표가 있으면 SOURCE" : "좌표가 없으면 MISSING")
    const connectionLevel = x.connectionLevel as ConnectionLevel
    if (!["FACILITY", "PORTAL", "ONSITE", "INFO_ONLY"].includes(connectionLevel)) fail(`${at}.connectionLevel`, "외부 자료는 DIRECT_SLOT 불가")
    const dataNature = x.dataNature as ExternalListing["dataNature"]
    if (!["REGISTRATION_STATUS", "RESOURCE_LISTING", "SOURCE_AVAILABILITY_FLAG"].includes(dataNature)) fail(`${at}.dataNature`, "외부 자료 성격만")
    const channelId = str(x.channelId, `${at}.channelId`, 60, true)
    if (channelId !== null && !channelById(channelId)) fail(`${at}.channelId`, "등록된 예약 경로")
    const e = x.eligibility
    if (!isObj(e) || (e.free !== null && typeof e.free !== "boolean")) return fail(`${at}.eligibility`, "이용 조건 객체")
    const extra = x.extra
    if (!isObj(extra) || Object.keys(extra).length > 20 || Object.values(extra).some((v) => v !== null && !["string", "number", "boolean"].includes(typeof v)) || JSON.stringify(extra).length > 2000)
      return fail(`${at}.extra`, "20개 이하 단일 값, 2KB 이하")
    const { scopes: _scopes, ...cleanExtra } = extra as ExternalListing["extra"] // 범위 추적은 서버가 소유
    return {
      source,
      externalId,
      kind,
      name: str(x.name, `${at}.name`, 200, false)!,
      sourceCategory: str(x.sourceCategory, `${at}.sourceCategory`, 200, true),
      sportCodes: x.sportCodes as string[],
      sportBasis: str(x.sportBasis, `${at}.sportBasis`, 300, false)!,
      address: str(x.address, `${at}.address`, 300, true),
      regionCode,
      location,
      coordinateStatus,
      operatorName: str(x.operatorName, `${at}.operatorName`, 200, true),
      agencyCode: str(x.agencyCode, `${at}.agencyCode`, 60, true),
      phone: str(x.phone, `${at}.phone`, 40, true),
      imageUrl: url(x.imageUrl, `${at}.imageUrl`),
      detailUrl: url(x.detailUrl, `${at}.detailUrl`),
      bookingUrl: url(x.bookingUrl, `${at}.bookingUrl`),
      channelId,
      connectionLevel,
      reservationMethod: str(x.reservationMethod, `${at}.reservationMethod`, 100, true),
      eligibility: {
        residency: str(e.residency, `${at}.eligibility.residency`, 200, true),
        qualification: str(e.qualification, `${at}.eligibility.qualification`, 200, true),
        capacity: str(e.capacity, `${at}.eligibility.capacity`, 100, true),
        free: e.free as boolean | null,
        feeText: str(e.feeText, `${at}.eligibility.feeText`, 200, true),
      },
      dataNature,
      sourceAvailabilityFlag: str(x.sourceAvailabilityFlag, `${at}.sourceAvailabilityFlag`, 10, true),
      sourceUpdatedAt: str(x.sourceUpdatedAt, `${at}.sourceUpdatedAt`, 40, true),
      extra: cleanExtra,
    }
  })
  return { source, scope, completeSnapshot: raw.completeSnapshot, inputs, run }
}

// ── 공유누리 → ListingInput ──────────────────────────────
function inRegion(address: string | null, regionCode: string): boolean {
  const kw = REGION_LEGAL_CODES[regionCode]?.addressKeyword
  if (!kw || !address) return true // 주소가 없으면 요청 지역 필터를 믿는다(sggCd)
  return address.includes(kw)
}

function eshareLevel(detail: EshareDetail | null, bookingUrl: string | null, detailUrl: string | null, channelId: string | null): Exclude<ConnectionLevel, "DIRECT_SLOT"> {
  if (detail?.rsvtNdlsYn === "Y") return "ONSITE"
  if (bookingUrl || detailUrl) return "FACILITY"
  if (channelId) return "PORTAL"
  return "INFO_ONLY"
}

function channelForUrl(url: string | null): string | null {
  if (!url) return null
  const host = new URL(url).hostname
  const ch = BOOKING_CHANNELS.find((c) => new URL(c.homeUrl).hostname === host)
  return ch?.channelId ?? null
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", middot: "·", hellip: "…" }

/**
 * 기관이 HTML로 준 안내문(공유누리 atpn 등)을 사람이 읽는 문장만 남긴다: 주석·스타일·태그 제거, 문단·목록·줄바꿈은 줄로, 엔티티 해제, 빈 줄 제거.
 * max를 넘으면 마지막 문장(또는 줄) 끝에서 자르고, 그런 곳이 없으면 말줄임표를 붙인다. 내용이 없으면 null.
 */
export function plainText(raw: string | null | undefined, max: number): string | null {
  if (!raw) return null
  const text = raw
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]*>?/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ""
    })
    .split("\n")
    .map((line) => line.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
  if (!text) return null
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const cut = Math.max(head.lastIndexOf("다."), head.lastIndexOf("요."), head.lastIndexOf("\n"))
  return cut >= max / 2 ? head.slice(0, head[cut] === "\n" ? cut : cut + 2).trim() : `${text.slice(0, max - 1).trim()}…`
}

export function eshareToListing(item: EshareListItem, detail: EshareDetail | null, kind: ListingKind, sport: { sportCodes: string[]; basis: string }, regionCode: string): ListingInput {
  const bookingUrl = safeExternalUrl(detail?.instUrlAddr ?? item.instUrlAddr)
  const detailUrl = safeExternalUrl(detail?.dtlUrlAddr)
  const agency = detail?.rsrcInstNm ?? detail?.lcInsttNm ?? null
  const channel = channelForAgency(agency) ?? channelById(channelForUrl(bookingUrl)) ?? (detailUrl || bookingUrl ? channelById("ESHARE") : null)
  const lat = detail?.lat ?? item.lat
  const lng = detail?.lot ?? item.lot
  const location: GeoPoint | null = lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0) ? { lat, lng } : null
  const address = [detail?.addr ?? item.addr, detail?.daddr ?? item.daddr].filter(Boolean).join(" ") || null
  const free = detail?.freeYn === "Y" ? true : detail?.freeYn === "N" ? false : null
  const fee = [detail?.amt1, detail?.amt2].filter((x): x is number => typeof x === "number" && x > 0)
  return {
    source: "ESHARE",
    externalId: item.rsrcNo,
    kind,
    name: detail?.rsrcNm ?? item.rsrcNm,
    sourceCategory: detail?.rsrcClsCd ? `${detail.rsrcClsCd}${detail.rsrcClsNm ? ` ${detail.rsrcClsNm}` : ""}` : item.requestedClass,
    sportCodes: sport.sportCodes,
    sportBasis: sport.basis,
    address,
    regionCode,
    location,
    coordinateStatus: location ? "SOURCE" : "MISSING",
    operatorName: agency,
    agencyCode: detail?.rsrcInstCd ?? null,
    phone: null,
    imageUrl: safeExternalUrl(item.imgFileUrlAddr),
    detailUrl,
    bookingUrl,
    channelId: channel?.channelId ?? null,
    connectionLevel: eshareLevel(detail, bookingUrl, detailUrl, channel?.channelId ?? null),
    reservationMethod: detail?.rsvtNdlsYn === "Y" ? "예약 불필요(기관 표시)" : bookingUrl ? "기관 온라인 예약" : channel ? "기관 포털에서 확인" : null,
    eligibility: { ...EMPTY_ELIGIBILITY, free, feeText: fee.length ? `기관 표시 금액 ${fee.map((x) => `${x.toLocaleString("ko-KR")}원`).join(" / ")}` : null, qualification: plainText(detail?.atpn, 200) },
    dataNature: detail?.usePsblYn ? "SOURCE_AVAILABILITY_FLAG" : "RESOURCE_LISTING",
    sourceAvailabilityFlag: detail?.usePsblYn ?? null,
    sourceUpdatedAt: detail?.updYmd ?? null,
    extra: {
      intro: plainText(detail?.rsrcIntr, 300),
      purpose: plainText(detail?.usePrpse, 200),
      linkedAgencyResource: detail?.linkRsrcYn ?? null,
      detailFetched: !!detail,
    },
  }
}

export interface EshareSyncOptions {
  regionCode?: string // 기본 INCHEON_YEONSU
  scopes?: Array<"sports" | "parking" | "education" | "resources">
  /** 상세 호출(관리기관·사용가능 표시·예약 URL 보강). 상세 키가 없으면 자동으로 끈다 */
  withDetails?: boolean
}

/** 공유누리 수집·반영(같은 프로세스 저장소). 범위마다 수집 실행 기록을 남긴다. 키가 없으면 호출 없이 NOT_CONFIGURED */
export async function syncEshare(ctx: Ctx, client: EshareClient | null, o: EshareSyncOptions = {}): Promise<ExternalSyncRun[]> {
  const runs: ExternalSyncRun[] = []
  for (const batch of await collectEshare(client, o, () => nowIso(ctx))) runs.push(await applyExternalBatch(ctx, batch))
  return runs
}

/** 공유누리 수집만(외부 호출·선별·분류). DB를 읽거나 쓰지 않는다 — 클라우드 반영은 이 배치를 비공개 Lambda로 보낸다 */
export async function collectEshare(client: EshareClient | null, o: EshareSyncOptions, now: Now): Promise<ExternalBatch[]> {
  const regionCode = o.regionCode ?? "INCHEON_YEONSU"
  const legal = REGION_LEGAL_CODES[regionCode]
  if (!legal) throw new OwndError("VALIDATION_FAILED", `외부 공공 데이터 지원 지역이 아니에요: ${regionCode}`)
  const region = { ctpvCd: legal.ctpvCd, sggCd: legal.sggCd }
  const batches: ExternalBatch[] = []
  const scopes = o.scopes ?? ["sports", "parking", "education", "resources"]
  const classOf: Record<string, EshareListClass> = { sports: "SPORTS", parking: "PARKING", education: "EDUCATION", resources: "ALL" }
  for (const scope of scopes) {
    const batch = startBatch(now, "ESHARE", scope)
    const run = batch.run
    const keyName = { sports: "sportsList", parking: "parkingList", education: "educationList", resources: "resourceList" }[scope] as "sportsList"
    if (!client || !client.o.keys[keyName]) {
      run.status = "NOT_CONFIGURED"
      run.notes.push("키 미설정 — 외부 호출 없음")
      batches.push(batch)
      continue
    }
    const callsBefore = client.calls
    try {
      const listed = await client.listAll(classOf[scope]!, region)
      run.fetched = listed.items.length
      run.skipped += listed.skipped
      if (!listed.complete) run.notes.push("페이지 상한 도달 — 일부만 수집(누락 표시 생략)")
      // 1차 선별(상세 호출 전): 지역·스포츠
      const prelim: Array<{ item: EshareListItem; kind: ListingKind }> = []
      for (const item of listed.items) {
        if (!inRegion(item.addr, regionCode)) {
          run.skipped++
          continue
        }
        if (scope === "education") {
          if (!classifyProgram(item.rsrcNm).include && !/강좌|교실|프로그램/.test(item.rsrcNm)) {
            run.skipped++
            continue
          }
          prelim.push({ item, kind: "PROGRAM" })
        } else if (scope === "resources") {
          if (item.requestedClass === "010700" || item.requestedClass === "040000") {
            run.skipped++
            continue
          }
          if (!classifySpace(item.rsrcNm, null, item.requestedClass).include) {
            run.skipped++
            continue
          }
          prelim.push({ item, kind: "FACILITY" })
        } else prelim.push({ item, kind: scope === "parking" ? "PARKING" : "FACILITY" })
      }
      // 상세 보강(계약 미확인 → 실패해도 목록 정보로 계속)
      const detailMap = new Map<string, EshareDetail>()
      const wantDetails = (o.withDetails ?? true) && !!client.o.keys.resourceDetail
      if (wantDetails && prelim.length) {
        try {
          const d = await client.details(prelim.map((p) => p.item.rsrcNo))
          for (const x of d.details) detailMap.set(x.rsrcNo, x)
          if (d.failed.length) run.notes.push(`상세 조회 실패 ${d.failed.length}건 — 목록 정보만 저장`)
        } catch (e) {
          run.notes.push(`상세 조회 중단: ${(e as Error).message}`)
        }
      } else if (!client.o.keys.resourceDetail) run.notes.push("상세 키 미설정 — 관리기관·사용가능 표시 없이 목록 정보만 저장")
      const inputs: ListingInput[] = []
      for (const { item, kind } of prelim) {
        const det = detailMap.get(item.rsrcNo) ?? null
        if (det?.delYn === "Y") {
          run.skipped++
          continue
        }
        let sport: { include: boolean; sportCodes: string[]; basis: string }
        if (kind === "PARKING") sport = { include: true, sportCodes: [], basis: "주차장(스포츠 시설 아님)" }
        else if (kind === "PROGRAM") sport = classifyProgram(det?.rsrcNm ?? item.rsrcNm, det?.usePrpse ?? det?.rsrcIntr)
        else sport = classifySpace(det?.rsrcNm ?? item.rsrcNm, det?.usePrpse ?? det?.rsrcIntr, det?.rsrcClsCd ?? item.requestedClass)
        if (!sport.include) {
          run.skipped++
          continue
        }
        inputs.push(eshareToListing(item, det, kind, sport, regionCode))
      }
      const dedup = dedupeInputs(inputs)
      batch.inputs = dedup.inputs
      run.skipped += dedup.identical + dedup.conflicting
      if (dedup.identical) run.notes.push(`목록 안 같은 내용 중복 ${dedup.identical}건 — 한 항목으로 합침`)
      if (dedup.conflicting) run.notes.push(`목록 안 같은 자원 번호·다른 내용 ${dedup.conflicting}건 — 먼저 나온 항목 사용, 출처에서 사라짐 표시 생략`)
      batch.completeSnapshot = listed.complete && dedup.conflicting === 0
      if (dedup.conflicting) run.status = "PARTIAL"
      if (run.notes.some((n) => n.startsWith("상세 조회"))) run.status = "PARTIAL"
    } catch (e) {
      run.status = "FAILED"
      run.error = e instanceof ExternalHttpError ? `${e.code}: ${e.message}` : (e as Error).message
      batch.inputs = []
      batch.completeSnapshot = false
    }
    run.apiCalls = client.calls - callsBefore
    batches.push(batch)
  }
  return batches
}

// ── 연수구 체육시설업 현황 ────────────────────────────────
export function businessToListing(r: SportsBusinessRow, source: "YEONSU_SPORTS_BUSINESS_CSV" | "YEONSU_SPORTS_BUSINESS_API", sourceUpdatedAt: string | null): ListingInput | null {
  const d = classifyBusiness(r.businessType, r.name)
  if (!d.include) return null
  return {
    source,
    externalId: businessExternalId(r),
    kind: "FACILITY",
    name: r.name,
    sourceCategory: r.businessType,
    sportCodes: d.sportCodes,
    sportBasis: d.basis,
    address: r.address,
    regionCode: "INCHEON_YEONSU",
    location: null,
    coordinateStatus: "MISSING",
    operatorName: null,
    agencyCode: null,
    phone: r.phone,
    imageUrl: null,
    detailUrl: null,
    bookingUrl: null,
    channelId: null,
    connectionLevel: "INFO_ONLY",
    reservationMethod: null,
    eligibility: EMPTY_ELIGIBILITY,
    dataNature: "REGISTRATION_STATUS",
    sourceAvailabilityFlag: null,
    sourceUpdatedAt,
    extra: { businessType: r.businessType, registrationNote: "연간 체육시설업 신고·등록 현황(현재 영업·빈자리 아님)" },
  }
}

export interface SportsBusinessImportOptions {
  source: "YEONSU_SPORTS_BUSINESS_CSV" | "YEONSU_SPORTS_BUSINESS_API"
  scope: string // "csv:<파일명>" | "api"
  sourceUpdatedAt: string | null
  parseSkipped?: number
  apiCalls?: number
  /** 받은 원본이 출처의 전체 목록인가(자동 API: 전체 건수와 일치·페이지 상한 미도달). 파일은 기본 true */
  complete?: boolean
  /** 진단용: 매핑에 없는 원본 필드 이름(값 없음) */
  unmappedFields?: string[]
}

export async function importSportsBusiness(ctx: Ctx, rows: SportsBusinessRow[], o: SportsBusinessImportOptions): Promise<ExternalSyncRun> {
  return applyExternalBatch(ctx, collectSportsBusiness(rows, o, () => nowIso(ctx)))
}

/**
 * 체육시설업 행 → 배치(DB 없음). 완전성 규칙(전체 스냅샷 = 출처에서 사라진 항목을 MISSING_FROM_SOURCE로 표시):
 * - 원본이 비어 있지 않은데 해석된 행이 0 → FAILED, 반영 안 함(필드 매핑 불일치를 '전부 사라짐'으로 오인하지 않음)
 * - 해석된 행이 모두 체육시설업 분류 밖 → FAILED, 반영 안 함(업종 값 어휘 불일치 가능)
 * - 일부 미해석 또는 원본 미완료(전체 건수 불일치·페이지 상한) → PARTIAL, 추가·갱신만 하고 '사라짐' 표시 안 함
 * - 그 외 → SUCCEEDED, 전체 스냅샷
 */
export function collectSportsBusiness(rows: SportsBusinessRow[], o: SportsBusinessImportOptions, now: Now): ExternalBatch {
  const batch = startBatch(now, o.source, o.scope.startsWith("csv") ? "csv" : o.scope, o.scope)
  const parseSkipped = o.parseSkipped ?? 0
  const sourceComplete = o.complete ?? true
  batch.run.fetched = rows.length + parseSkipped
  batch.run.skipped = parseSkipped
  batch.run.apiCalls = o.apiCalls ?? 0
  for (const r of rows) {
    const l = businessToListing(r, o.source, o.sourceUpdatedAt)
    if (l) batch.inputs.push(l)
    else batch.run.skipped++
  }
  // 원본 목록 안 같은 시설 반복(업종·상호·주소가 같은 행) → 한 항목으로 합친다. 서버 검증은 배치 안 중복 ID를 거절한다
  const dedup = dedupeInputs(batch.inputs)
  batch.inputs = dedup.inputs
  batch.run.skipped += dedup.identical + dedup.conflicting
  if (dedup.identical) batch.run.notes.push(`원본 안 같은 내용 중복 ${dedup.identical}행 — 한 항목으로 합침`)
  if (dedup.conflicting) batch.run.notes.push(`원본 안 같은 시설·다른 내용 중복 ${dedup.conflicting}행 — 먼저 나온 행 사용, 확인 필요`)
  batch.run.notes.push("연간 등록 현황: 현재 영업·빈자리 판단에 쓰지 않음", "좌표 없음 — 지도 표시는 지오코딩 후(수동 실행)")
  if (o.unmappedFields?.length) batch.run.notes.push(`매핑에 없는 원본 필드: ${o.unmappedFields.slice(0, 10).join(", ").slice(0, 200)}`)
  const original = rows.length + parseSkipped
  if (original > 0 && rows.length === 0) {
    batch.run.status = "FAILED"
    batch.run.error = `원본 ${original}행을 하나도 해석하지 못했어요(필드 매핑 확인 필요) — 반영하지 않음`
    batch.inputs = []
  } else if (rows.length > 0 && batch.inputs.length === 0) {
    batch.run.status = "FAILED"
    batch.run.error = `해석한 ${rows.length}행이 모두 체육시설업 분류 밖이에요(업종 값 형식 확인 필요) — 반영하지 않음`
    batch.inputs = []
  } else if (parseSkipped > 0 || !sourceComplete) {
    batch.run.status = "PARTIAL"
    batch.run.notes.push(parseSkipped > 0 ? `필수 필드 미해석 ${parseSkipped}행 — 출처에서 사라짐 표시 생략` : "원본이 전체 목록이 아님(전체 건수 불일치·페이지 상한) — 출처에서 사라짐 표시 생략")
  } else if (dedup.conflicting > 0) {
    // 같은 시설이 다른 내용으로 반복 → 출처가 모호하므로 전체 스냅샷으로 쓰지 않는다('사라짐' 표시 생략)
    batch.run.status = "PARTIAL"
    batch.run.notes.push("원본에 내용이 다른 중복이 있어 출처에서 사라짐 표시 생략")
  } else batch.completeSnapshot = true
  return batch
}

/**
 * 배치 안 externalId 중복 정리. 내용까지 같은 반복은 하나로 합치고(identical), 내용이 다른 반복은 먼저 나온 행을 쓰되 개수를 센다(conflicting).
 * 같은 내용 반복은 완전 스냅샷을 유지하고, 다른 내용 반복은 출처가 모호하므로 수집기가 PARTIAL(완전 스냅샷 아님)로 낮춘다.
 */
export function dedupeInputs(inputs: ListingInput[]): { inputs: ListingInput[]; identical: number; conflicting: number } {
  const first = new Map<string, { at: number; json: string }>()
  const out: ListingInput[] = []
  let identical = 0
  let conflicting = 0
  for (const l of inputs) {
    const json = JSON.stringify(l)
    const prior = first.get(l.externalId)
    if (!prior) {
      first.set(l.externalId, { at: out.length, json })
      out.push(l)
    } else if (prior.json === json) identical++
    else conflicting++
  }
  return { inputs: out, identical, conflicting }
}

export function notConfiguredBatch(source: ImportableSource, scope: string, note: string, now: Now): ExternalBatch {
  const batch = startBatch(now, source, scope)
  batch.run.status = "NOT_CONFIGURED"
  batch.run.notes.push(note)
  return batch
}

// ── 주소 지오코딩(외부 자원 좌표 보충) ─────────────────────
// 수집과 같은 분리: 대상 조회(DB) → Mac에서 카카오 호출(키는 Mac에만) → 배치 → 서버 재검증 후 반영.
// 출처 좌표(SOURCE)는 덮어쓰지 않고, 지오코딩한 주소가 지금 주소와 다르면(그 사이 출처가 바뀜) 반영하지 않는다.
// 근거(geocodedBy·geocodedAt·geocodedFromAddress)는 extra에 남고, 출처 재수집 때 주소가 그대로면 유지된다.
const GEO_KEYS = ["geocodedBy", "geocodedAt", "geocodedFromAddress"] as const
function geocodedFrom(l: Pick<ExternalListing, "extra" | "address">): string | null {
  const v = l.extra?.geocodedFromAddress
  return typeof v === "string" ? v : null
}
function geocodeProvenance(l: Pick<ExternalListing, "extra">): ExternalListing["extra"] {
  return Object.fromEntries(GEO_KEYS.filter((k) => l.extra?.[k] !== undefined).map((k) => [k, l.extra[k]!]))
}

export interface GeocodeTarget {
  source: ImportableSource
  externalId: string
  address: string
}
export interface GeocodeBatch {
  provider: string
  generatedAt: IsoUtc
  items: Array<GeocodeTarget & { location: GeoPoint; geocodedAt: IsoUtc }>
}
export const GEOCODE_BATCH_MAX = 500

/** 좌표가 없고 주소가 있는 활성 외부 자원(상한). 관리 작업 external-geocode-targets의 결과 */
export async function geocodeTargets(ctx: Ctx, limit: number): Promise<GeocodeTarget[]> {
  const n = Math.min(GEOCODE_BATCH_MAX, Math.max(1, Math.floor(limit)))
  const rows = await ctx.repo.read((s) => s.find("externalListings", { coordinateStatus: "MISSING", status: "ACTIVE" }, { orderBy: [["listingId", "asc"]], limit: n * 2 }))
  return rows
    .filter((l): l is ExternalListing & { address: string } => !!l.address && (IMPORTABLE_SOURCES as readonly string[]).includes(l.source))
    .slice(0, n)
    .map((l) => ({ source: l.source as ImportableSource, externalId: l.externalId, address: l.address }))
}

/** Mac(키 보유)에서 대상 주소를 지오코딩해 배치를 만든다(DB 없음). 결과 없음·모호·실패는 배치에 넣지 않는다 */
export async function collectGeocodes(targets: GeocodeTarget[], geocoder: AddressGeocoder, now: Now): Promise<{ batch: GeocodeBatch; attempted: number; notFound: number; failed: number }> {
  const batch: GeocodeBatch = { provider: geocoder.provider, generatedAt: now(), items: [] }
  let notFound = 0
  let failed = 0
  for (const t of targets.slice(0, GEOCODE_BATCH_MAX)) {
    try {
      const g = await geocoder.geocode(t.address)
      if (!g) notFound++
      else batch.items.push({ ...t, location: g.location, geocodedAt: now() })
    } catch {
      failed++
    }
  }
  return { batch, attempted: Math.min(targets.length, GEOCODE_BATCH_MAX), notFound, failed }
}

/** 서버 재검증(Mac을 믿지 않음). 한 항목이라도 틀리면 전체 거절 */
export function validateGeocodeBatch(raw: unknown): GeocodeBatch {
  const fail = (where: string, why: string): never => {
    throw new OwndError("VALIDATION_FAILED", `지오코딩 배치가 올바르지 않아요: ${where} — ${why}`, { where })
  }
  if (!isObj(raw)) return fail("batch", "객체 필요")
  if (raw.provider !== "kakao-local-address") fail("provider", "kakao-local-address")
  if (!isIso(raw.generatedAt)) fail("generatedAt", "ISO 시각")
  if (!Array.isArray(raw.items) || raw.items.length > GEOCODE_BATCH_MAX) return fail("items", `${GEOCODE_BATCH_MAX}개 이하 배열`)
  const seen = new Set<string>()
  const items = raw.items.map((x, i) => {
    const at = `items[${i}]`
    if (!isObj(x)) return fail(at, "객체 필요")
    if (!(IMPORTABLE_SOURCES as readonly string[]).includes(String(x.source))) fail(`${at}.source`, IMPORTABLE_SOURCES.join("|"))
    if (typeof x.externalId !== "string" || !x.externalId || x.externalId.length > 200 || CONTROL.test(x.externalId)) fail(`${at}.externalId`, "1~200자 문자열")
    if (typeof x.address !== "string" || !x.address || x.address.length > 300 || CONTROL.test(x.address)) fail(`${at}.address`, "1~300자 문자열")
    const k = `${x.source}|${x.externalId}`
    if (seen.has(k)) fail(at, "배치 안 중복")
    seen.add(k)
    const g = x.location as GeoPoint
    if (!isObj(g) || typeof g.lat !== "number" || typeof g.lng !== "number" || !Number.isFinite(g.lat) || !Number.isFinite(g.lng) || Math.abs(g.lat) > 90 || Math.abs(g.lng) > 180 || (g.lat === 0 && g.lng === 0)) fail(`${at}.location`, "{lat, lng}")
    if (!isIso(x.geocodedAt)) fail(`${at}.geocodedAt`, "ISO 시각")
    return { source: x.source as ImportableSource, externalId: x.externalId as string, address: x.address as string, location: { lat: g.lat, lng: g.lng }, geocodedAt: x.geocodedAt as string }
  })
  return { provider: raw.provider as string, generatedAt: raw.generatedAt as string, items }
}

/** 반영: 좌표 없음·지오코딩 좌표만 갱신. 출처 좌표·주소 변경·없는 항목은 건너뛴다 */
export async function applyGeocodeBatch(ctx: Ctx, batch: GeocodeBatch): Promise<{ applied: number; unchanged: number; skippedSourceCoordinates: number; skippedAddressChanged: number; notFound: number }> {
  const out = { applied: 0, unchanged: 0, skippedSourceCoordinates: 0, skippedAddressChanged: 0, notFound: 0 }
  const at = nowIso(ctx)
  await ctx.repo.tx(async (s) => {
    for (const it of batch.items) {
      const l = await s.get("externalListings", { source: it.source, externalId: it.externalId })
      if (!l) {
        out.notFound++
        continue
      }
      if (l.coordinateStatus === "SOURCE") {
        out.skippedSourceCoordinates++
        continue
      }
      if (l.address !== it.address) {
        out.skippedAddressChanged++
        continue
      }
      if (l.coordinateStatus === "GEOCODED" && l.location && l.location.lat === it.location.lat && l.location.lng === it.location.lng && geocodedFrom(l) === it.address) {
        out.unchanged++
        continue
      }
      await s.update("externalListings", { listingId: l.listingId }, {
        location: it.location,
        coordinateStatus: "GEOCODED",
        updatedAt: at,
        extra: { ...l.extra, geocodedBy: batch.provider, geocodedAt: it.geocodedAt, geocodedFromAddress: it.address },
      })
      out.applied++
    }
  })
  return out
}

/** 로컬 저장소 지오코딩(명시적 실행 전용, 상한 개수) — 클라우드와 같은 대상·수집·검증·반영 경로 */
export async function geocodeMissing(ctx: Ctx, geocoder: AddressGeocoder, o: { limit: number }): Promise<{ attempted: number; geocoded: number; notFound: number; failed: number }> {
  const targets = await geocodeTargets(ctx, o.limit)
  const c = await collectGeocodes(targets, geocoder, () => nowIso(ctx))
  const r = await applyGeocodeBatch(ctx, validateGeocodeBatch(JSON.parse(JSON.stringify(c.batch))))
  return { attempted: c.attempted, geocoded: r.applied + r.unchanged, notFound: c.notFound, failed: c.failed }
}

// ── 조회 ─────────────────────────────────────────────────
function freshness(l: Pick<ExternalListing, "source" | "fetchedAt" | "sourceUpdatedAt">, now: Date): "FRESH" | "STALE" | "UNKNOWN" {
  const days = (iso: string) => (now.getTime() - new Date(iso).getTime()) / 86_400_000
  if (l.source.startsWith("YEONSU_SPORTS_BUSINESS")) {
    if (!l.sourceUpdatedAt || Number.isNaN(new Date(l.sourceUpdatedAt).getTime())) return "UNKNOWN"
    return days(l.sourceUpdatedAt) <= ANNUAL_FRESH_DAYS ? "FRESH" : "STALE"
  }
  return days(l.fetchedAt) <= FRESH_DAYS ? "FRESH" : "STALE"
}

function regionLabel(code: string | null): string {
  return code ? (REGIONS[code]?.label ?? code) : "지역 미상"
}

function listingSummary(l: ExternalListing, now: Date, center: GeoPoint | null): PlaceSummary {
  const channel = channelById(l.channelId)
  return {
    kind: "EXTERNAL_LISTING",
    id: l.listingId,
    listingKind: l.kind,
    name: l.name,
    sportCodes: l.sportCodes,
    regionLabel: regionLabel(l.regionCode),
    address: l.address,
    location: l.location,
    distanceKm: center && l.location ? Math.round(haversineKm(center, l.location) * 100) / 100 : null,
    connectionLevel: l.connectionLevel as Exclude<ConnectionLevel, "DIRECT_SLOT">,
    dataNature: l.dataNature,
    source: l.source,
    sourceLabel: SOURCE_LABEL[l.source],
    operatorName: l.operatorName,
    imageUrl: l.imageUrl,
    sourceUpdatedAt: l.sourceUpdatedAt,
    fetchedAt: l.fetchedAt,
    freshness: freshness(l, now),
    channel: channelView(channel, l.connectionLevel as Exclude<ConnectionLevel, "DIRECT_SLOT">, { phone: l.phone, reservationNotNeeded: l.reservationMethod?.startsWith("예약 불필요") }),
    owndReviews: "NOT_APPLICABLE",
  }
}

export interface PlacesQuery {
  sport?: string
  region?: string
  q?: string
  kind?: ListingKind
  lat?: number
  lng?: number
  radiusKm?: number
  include?: Array<"ownd" | "external">
  limit?: number
}

/** 소비자 통합 검색: 오운디 자체 시설(예약 가능 재고) + 외부 자원(예약 경로 안내) */
export async function places(ctx: Ctx, q: PlacesQuery): Promise<PlacesRes> {
  const now = ctx.clock.now()
  const include = q.include?.length ? q.include : ["ownd", "external"]
  const center = q.lat !== undefined && q.lng !== undefined && Number.isFinite(q.lat) && Number.isFinite(q.lng) ? { lat: q.lat, lng: q.lng } : null
  if (q.radiusKm !== undefined && (!center || !Number.isFinite(q.radiusKm) || q.radiusKm <= 0 || q.radiusKm > 100)) {
    throw new OwndError("VALIDATION_FAILED", "주변 검색 반경은 좌표와 함께 0km 초과 100km 이하로 지정해야 해요.")
  }
  const text = q.q?.trim() ? q.q.replace(/\s+/g, "").toLowerCase() : null
  const items: PlaceSummary[] = []
  if (include.includes("ownd") && (!q.kind || q.kind === "FACILITY")) {
    const own = await listFacilities(ctx, { sport: q.sport, region: q.region, lat: center?.lat, lng: center?.lng })
    for (const f of own.items) {
      if (q.radiusKm !== undefined && (f.distanceKm == null || f.distanceKm > q.radiusKm)) continue
      if (text && !f.name.replace(/\s+/g, "").toLowerCase().includes(text)) continue
      items.push({
        kind: "OWND_FACILITY",
        id: f.facilityId,
        name: f.name,
        sportCodes: f.sports,
        regionLabel: f.regionLabel,
        location: f.location,
        distanceKm: f.distanceKm ?? null,
        connectionLevel: "DIRECT_SLOT",
        dataNature: "OWND_INVENTORY",
        ownership: f.ownership,
        imageUrl: f.imageUrls[0] ?? null,
        nextAvailableStartsAt: f.nextAvailable?.startsAt ?? null,
        minPriceKrw: f.minPrice?.amount ?? null,
        ratingAvg: f.ratingAvg,
        reviewCount: f.reviewCount,
      })
    }
  }
  let externalCount = 0
  if (include.includes("external")) {
    const rows = await ctx.repo.read((s) => s.find("externalListings", { status: "ACTIVE", ...(q.region ? { regionCode: q.region } : {}) }, { orderBy: [["name", "asc"]] }))
    for (const l of rows) {
      if (q.kind ? l.kind !== q.kind : l.kind === "PARKING") continue // 주차장은 kind=PARKING으로 명시할 때만
      if (q.sport && !l.sportCodes.includes(q.sport)) continue
      if (text && !l.name.replace(/\s+/g, "").toLowerCase().includes(text)) continue
      // 자체 시설과 연결(LINKED)된 외부 항목은 자체 시설 결과로 대신한다(중복 노출 방지)
      if (l.mergeState === "LINKED" && l.linkedFacilityId) continue
      const item = listingSummary(l, now, center)
      if (q.radiusKm !== undefined && (item.distanceKm == null || item.distanceKm > q.radiusKm)) continue
      items.push(item)
      externalCount++
    }
  }
  // 정렬: 오운디 예약 가능 → 외부(거리 → 이름)
  items.sort((a, b) => {
    const ra = a.kind === "OWND_FACILITY" ? 0 : 1
    const rb = b.kind === "OWND_FACILITY" ? 0 : 1
    if (ra !== rb) return ra - rb
    const da = a.distanceKm ?? Number.POSITIVE_INFINITY
    const db = b.distanceKm ?? Number.POSITIVE_INFINITY
    if (da !== db) return da - db
    return a.name.localeCompare(b.name, "ko")
  })
  const limit = Math.min(200, q.limit ?? 100)
  const sources = await sourceSummary(ctx)
  void externalCount
  return {
    items: items.slice(0, limit),
    total: items.length,
    regionSupported: !q.region || !!REGION_LEGAL_CODES[q.region] || !!REGIONS[q.region],
    sources,
  }
}

async function sourceSummary(ctx: Ctx): Promise<PlacesRes["sources"]> {
  return ctx.repo.read(async (s) => {
    const out: PlacesRes["sources"] = []
    for (const source of ["ESHARE", "YEONSU_SPORTS_BUSINESS_CSV", "YEONSU_SPORTS_BUSINESS_API"] as const) {
      const listings = await s.count("externalListings", { source, status: "ACTIVE" })
      const last = (await s.find("externalSyncRuns", { source }, { orderBy: [["startedAt", "desc"]], limit: 1 }))[0]
      const lastOk = (await s.find("externalSyncRuns", { source, status: { in: ["SUCCEEDED", "PARTIAL"] } }, { orderBy: [["finishedAt", "desc"]], limit: 1 }))[0]
      out.push({ source, sourceLabel: SOURCE_LABEL[source], listings, lastFetchedAt: lastOk?.finishedAt ?? null, lastRunStatus: last?.status ?? null })
    }
    return out
  })
}

const PARKING_RADIUS_KM = 1.5

async function parkingNear(s: Store, center: GeoPoint, radiusKm: number) {
  const rows = await s.find("externalListings", { kind: "PARKING", status: "ACTIVE" })
  return rows
    .filter((p) => p.location)
    .map((p) => ({ p, d: haversineKm(center, p.location!) }))
    .filter((x) => x.d <= radiusKm)
    .sort((a, b) => a.d - b.d)
    .slice(0, 10)
    .map(({ p, d }) => ({ listingId: p.listingId, name: p.name, address: p.address, distanceKm: Math.round(d * 100) / 100, free: p.eligibility.free, bookingUrl: p.bookingUrl }))
}

export async function externalPlaceDetail(ctx: Ctx, listingId: string): Promise<ExternalPlaceDetailRes> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    const l = await s.get("externalListings", { listingId })
    if (!l) throw new OwndError("NOT_FOUND", "외부 시설 정보를 찾을 수 없어요.", { listingId })
    const channel = channelById(l.channelId)
    const notes: string[] = []
    if (l.dataNature === "REGISTRATION_STATUS") notes.push(`${l.sourceUpdatedAt ?? "기준일 미상"} 기준 연간 체육시설업 등록 현황이에요. 지금 영업 중인지·빈자리가 있는지는 알 수 없어요.`)
    if (l.dataNature === "SOURCE_AVAILABILITY_FLAG") notes.push(`기관 표시: ${l.sourceAvailabilityFlag === "Y" ? "사용 가능 자원" : "사용 불가 자원"} — 특정 날짜·시간의 빈자리(실시간 슬롯)가 아니에요.`)
    if (l.dataNature === "RESOURCE_LISTING") notes.push("공공 개방 자원 목록이에요. 시간별 빈자리는 기관 예약 화면에서 확인해야 해요.")
    notes.push("오운디에서 예약·결제되는 시설이 아니에요. 기관 사이트로 이동해도 예약이 완료된 것은 아니에요.")
    if (l.coordinateStatus === "MISSING") notes.push("좌표가 없어 지도에 표시하지 않아요.")
    if (l.coordinateStatus === "GEOCODED") notes.push("지도 위치는 주소로 추정한 좌표예요.")
    const nearbyParking = l.location && l.kind !== "PARKING" ? await parkingNear(s, l.location, PARKING_RADIUS_KM) : []
    const related = l.kind === "FACILITY" && (l.operatorName || l.address)
      ? (await s.find("externalListings", { kind: "PROGRAM", status: "ACTIVE" }))
          .filter((p) => (l.operatorName && p.operatorName === l.operatorName) || (l.address && p.address && normAddr(p.address) === normAddr(l.address)))
          .slice(0, 10)
          .map((p) => ({ listingId: p.listingId, name: p.name, sportCodes: p.sportCodes, reservationMethod: p.reservationMethod }))
      : []
    const { contentHash: _h, mergeCandidateFacilityIds: _m, linkedFacilityId: _k, mergeState: _s, ...pub } = l
    return {
      listing: { ...pub, extra: Object.fromEntries(Object.entries(pub.extra).filter(([k]) => k !== "scopes")) },
      sourceLabel: SOURCE_LABEL[l.source],
      freshness: freshness(l, now),
      channel: channelView(channel, l.connectionLevel as Exclude<ConnectionLevel, "DIRECT_SLOT">, { phone: l.phone, reservationNotNeeded: l.reservationMethod?.startsWith("예약 불필요") }),
      dataNotes: notes,
      nearbyParking,
      relatedPrograms: related,
      owndReviews: "NOT_APPLICABLE",
    }
  })
}

export async function nearbyParking(ctx: Ctx, center: GeoPoint, radiusKm = PARKING_RADIUS_KM) {
  if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) throw new OwndError("VALIDATION_FAILED", "좌표(lat, lng)가 필요해요.")
  const r = Math.min(5, Math.max(0.1, radiusKm))
  return { items: await ctx.repo.read((s) => parkingNear(s, center, r)) }
}

export function bookingChannels() {
  return { items: BOOKING_CHANNELS.map((c) => channelView(c, c.defaultLevel)!).filter(Boolean), allowedHosts: ALLOWED_EXTERNAL_HOSTS }
}

/** 사장님 시설과 같은 곳으로 보이는 외부 자료(덮어쓰지 않음, 확인용) */
export async function ownerExternalMatches(ctx: Ctx, facilityId: string) {
  return ctx.repo.read(async (s) => {
    const f = await s.get("facilities", { facilityId })
    const rows = await s.find("externalListings", { status: "ACTIVE", kind: "FACILITY" })
    return {
      items: rows
        .filter((l) => l.mergeCandidateFacilityIds.includes(facilityId) || l.linkedFacilityId === facilityId)
        .map((l) => ({ listingId: l.listingId, name: l.name, source: l.source, sourceLabel: SOURCE_LABEL[l.source], address: l.address, mergeState: l.mergeState, distanceKm: f?.location && l.location ? Math.round(haversineKm(f.location, l.location) * 100) / 100 : null })),
    }
  })
}

export type { IsoUtc }

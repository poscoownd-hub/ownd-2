// 조건 기반 장소 재정렬(POST /search/conversations/:id/place-ranking, 호환 유지): 대화에 쌓인 ACTIVE 조건으로 장소를 다시 줄 세운다.
// 코드로 계산할 수 있는 조건은 domain/placeRanking.ts, 의미 조건(시원함·청결 등)은 판단기(Jev) semanticFit으로 판단한다.
// 홈 검색은 이 경로가 아니라 services/homeSearch.ts(Jev 직접 점수 + 기록)를 쓴다. 장소 입력 정리·근거 보강은 둘이 함께 쓴다.

import type { PlaceFitRow, PlaceRankInput, PlaceRankingRes } from "../contract/api.ts"
import { OwndError } from "../contract/errors.ts"
import { type Ctx, mustGet, nowIso } from "./context.ts"
import { aspectSummary } from "./facilities.ts"
import { JudgeMeter } from "./judgeMeter.ts"
import type { Store } from "../ports/repository.ts"
import {
  PLACE_RANK_ALGORITHM_VERSION,
  applyNegation,
  orderPlaces,
  placeCodeFit,
  type PlaceFacilityEvidence,
  type PlaceRankCondition,
} from "../domain/placeRanking.ts"

/** 한 번에 받는 장소 수 상한 */
export const MAX_RANK_PLACES = 250

const SOURCES = new Set(["OWND", "PUBLIC", "KAKAO"])
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null)
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null)

export function normalizeInput(raw: unknown): PlaceRankInput[] {
  if (!Array.isArray(raw)) throw new OwndError("VALIDATION_FAILED", "places는 배열이어야 해요.")
  if (raw.length > MAX_RANK_PLACES) throw new OwndError("VALIDATION_FAILED", `장소는 한 번에 ${MAX_RANK_PLACES}곳까지 보낼 수 있어요.`)
  const seen = new Set<string>()
  return raw.map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>
    const key = str(o.key, 120)
    const name = str(o.name, 200)
    if (!key || !name || !SOURCES.has(String(o.source))) throw new OwndError("VALIDATION_FAILED", `places[${i}]에 key·name·source가 필요해요.`)
    if (seen.has(key)) throw new OwndError("VALIDATION_FAILED", `places[${i}].key가 중복됐어요.`)
    seen.add(key)
    return {
      key,
      source: o.source as PlaceRankInput["source"],
      name,
      category: str(o.category, 200),
      address: str(o.address, 300),
      regionCode: str(o.regionCode, 60),
      sportCodes: Array.isArray(o.sportCodes) ? o.sportCodes.filter((c): c is string => typeof c === "string").slice(0, 20) : [],
      distanceKm: num(o.distanceKm),
      minPriceKrw: num(o.minPriceKrw),
      facilityId: o.source === "OWND" ? str(o.facilityId, 80) : null,
    }
  })
}

/** 장소 근거: 오운디 시설(설비·설명·후기 집계)과 저장된 공공 목록(출처 상세). 공공 목록은 저장된 종목·지역·무료 여부로 입력을 보정한다 */
export async function placeEvidence(s: Store, places: PlaceRankInput[]) {
  // 오운디 시설 근거(설비·소유 형태·설명·검증된 후기 집계)
  const ids = [...new Set(places.map((p) => p.facilityId).filter((x): x is string => !!x))]
  const facilities = ids.length ? await s.find("facilities", { facilityId: { in: ids } }) : []
  const evidence = new Map<string, PlaceFacilityEvidence & { description: string; updatedAt: string; aspects: Awaited<ReturnType<typeof aspectSummary>> }>()
  for (const f of facilities) {
    const spaces = await s.find("spaces", { facilityId: f.facilityId })
    const indoor = spaces.length && spaces.every((x) => x.indoor === spaces[0].indoor) ? spaces[0].indoor : undefined
    evidence.set(f.facilityId, { amenities: f.amenities, ownership: f.ownership, description: f.description, updatedAt: f.updatedAt, aspects: await aspectSummary(s, f.facilityId), indoor })
  }
  // 공공시설도 저장된 출처 상세 설명·이용 조건을 근거로 사용한다(목록의 이름만 보내지 않음).
  const externalIds = places.filter((p) => p.source === "PUBLIC" && p.key.startsWith("stored:")).map((p) => p.key.slice(7))
  const listings = externalIds.length ? await s.find("externalListings", { listingId: { in: externalIds }, status: "ACTIVE" }) : []
  for (const l of listings) {
    const description = [l.name, l.sourceCategory, l.extra.intro, l.extra.purpose, l.eligibility.qualification, l.eligibility.feeText, l.eligibility.free === true ? "기관 표시: 이용요금 무료" : null].filter((x) => typeof x === "string").join(" · ").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")
    evidence.set(`stored:${l.listingId}`, { amenities: null, ownership: null, description, updatedAt: l.updatedAt, aspects: [] })
    const p = places.find((p) => p.key === `stored:${l.listingId}`)!
    p.sportCodes = l.sportCodes
    p.regionCode = l.regionCode
    p.minPriceKrw = l.eligibility.free === true ? 0 : null
  }
  return evidence
}

export async function rankPlaces(ctx: Ctx, userId: string, conversationId: string, body: unknown): Promise<PlaceRankingRes> {
  const places = normalizeInput((body as { places?: unknown } | null)?.places)
  const loaded = await ctx.repo.read(async (s) => {
    const conv = await mustGet(s.get("conversations", { conversationId }), "검색 대화", { conversationId })
    if (conv.userId !== userId) throw new OwndError("FORBIDDEN", "내 검색 대화만 쓸 수 있어요.")
    const conds = await s.find("conditions", { conversationId })
    const versions = conds.length ? await s.find("conditionVersions", { conditionVersionId: { in: conds.map((c) => c.currentVersionId) } }) : []
    const vMap = new Map(versions.map((v) => [v.conditionVersionId, v]))
    const active: PlaceRankCondition[] = conds
      .map((c) => ({ c, v: vMap.get(c.currentVersionId) }))
      .filter((x) => x.v && x.v.status === "ACTIVE")
      .map(({ c, v }) => ({ id: c.conditionId, facet: c.facet, mode: v!.mode, priority: v!.priority, payload: v!.payload }))
    const evidence = await placeEvidence(s, places)
    return { active, evidence }
  })

  const { active, evidence } = loaded
  const prices = places.map((p) => p.minPriceKrw).filter((x): x is number => x !== null)
  const rc = { priceMin: prices.length ? Math.min(...prices) : null, priceMax: prices.length ? Math.max(...prices) : null }
  const meter = new JudgeMeter("SEMANTIC_FIT", conversationId)
  const fitsByKey = new Map<string, PlaceFitRow[]>()

  await Promise.all(
    places.map(async (p) => {
      const ev = evidence.get(p.facilityId ?? p.key) ?? null
      const fits: PlaceFitRow[] = []
      for (const c of active) {
        const code = placeCodeFit(p, c, ev, rc)
        let fit: number | null
        if (code !== "SEMANTIC") fit = code
        else {
          // 의미 조건: 장소가 가진 근거만 판단기에 준다(오운디 시설은 설명·설비·후기 집계, 그 외는 이름·분류·주소)
          const facilityDescription = ev ? ev.description : [p.name, p.category, p.address].filter(Boolean).join(" · ")
          const reviewAspects = (ev?.aspects ?? []).map((a) => ({ aspect: a.aspect as never, positive: a.positive, negative: a.negative, mixed: a.mixed, sample: a.sample }))
          const evidenceVersion = ev ? `facility@${ev.updatedAt}|reviews:${reviewAspects.reduce((sum, a) => sum + a.sample, 0)}` : `place:${p.source}:${p.key}`
          try {
            const out = await meter.time(
              1,
              () => ctx.judge.semanticFit({ facet: c.facet, direction: "MORE", evidence: { evidenceVersion, facilityDescription, amenities: ev?.amenities ?? [], spaceAttributes: ev?.indoor === undefined ? {} : { indoor: ev.indoor }, reviewAspects } }),
              (o) => (o.insufficientEvidence || o.fit === null ? 1 : 0),
            )
            fit = out.insufficientEvidence ? null : out.fit
          } catch (error) {
            if (error instanceof OwndError && error.code === "SERVICE_UNAVAILABLE") throw error
            fit = null
          }
        }
        fits.push({ conditionId: c.id, facet: c.facet, mode: c.mode, fit: applyNegation(c, fit) })
      }
      fitsByKey.set(p.key, fits)
    }),
  )

  const row = meter.row(nowIso(ctx))
  if (row) await ctx.repo.tx(async (s) => void (await s.insert("judgeCalls", row)))
  return {
    conversationId,
    conditionCount: active.length,
    algorithmVersion: PLACE_RANK_ALGORITHM_VERSION,
    judgeVersion: row?.judgeVersion ?? "none",
    items: orderPlaces(places, active, fitsByKey),
  }
}

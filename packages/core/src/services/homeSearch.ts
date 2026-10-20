// 홈 장소 검색(v10, POST /api/search/home): Jev 직접 재정렬은 그대로 두고, 같은 요청에서 데이터 축적 구조에 기록한다.
//   대화(searchKey당 1개) → 턴(turnKey당 1개: 마스킹 원문·파서·Jev 분류·조건 전이) → 실행(executionKey당 1개, search_kind=PLACE)
//   → 실행 조건(그 시점 ACTIVE 조건 버전, 가중치 없음) → 장소 후보(Jev가 평가한 전부) → 후보 공급 요약 → (앱) 노출·클릭·예약 이벤트
// - 정렬: Jev 점수 내림차순, 동점은 가까운 순. 이전 홈 재정렬(POST /search/place-ranking)과 같은 Jev 요청(같은 상태·같은 질문)을 보낸다.
//   조건은 정렬에 쓰지 않는다(사용자 결정 10/17: "입력한 내용을 바탕으로 JEV가 우선순위를 판단해서 재정렬"). 조건은 의도·수요 분석용 기록이다.
// - 지연: 조건 분류(Jev)와 재정렬(Jev)을 동시에 호출한다. 실측(10/17, 60곳): 재정렬 0.29~0.43초, 분류 0.36~0.39초, 동시 0.38~0.42초.
// - 실패: 재정렬 실패는 그대로 오류(앱은 기본 순서 유지). 조건 분류 실패는 해석 보류로 기록하고 재정렬 결과는 돌려준다.
//   턴은 재정렬 성공 여부와 관계없이 남는다(다시 시도하면 같은 턴을 쓰고 새로 분류하지 않음).
// - 카카오 장소: 재정렬 입력에만 쓰고 카카오 정보(ID·이름·주소)는 저장하지 않는다. 후보 행에는 출처·순위·점수·거리만 남긴다.
// - 검색 블록(contextTurnKeys): 앱이 지금 보이는 블록의 turnKey를 보내면 Jev 문맥은 그 입력들만 쓴다(블록 X로 뺀 입력은 문맥에서 빠짐).
//   X 자체는 기록하지 않는다(사용자 결정 10/17: 철회 턴·조건 되돌리기 없음). 그래서 뺀 입력의 조건은 기록상 그대로 남는다.

import type { HomeSearchReq, HomeSearchRes, PlaceRankInput } from "../contract/api.ts"
import type { Money, PlaceCandidate, PlaceSupplySnapshot, QueryTurn } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { conditionLabel } from "../domain/conditions.ts"
import { medianInt } from "../domain/money.ts"
import { maskPii } from "../domain/parser.ts"
import type { DirectPlaceRankOutput, JevClient } from "../ports/external.ts"
import type { Store } from "../ports/repository.ts"
import { touchSession } from "./accounts.ts"
import { type Ctx, findIdempotent, mustGet, nowIso, requestHash, requireString } from "./context.ts"
import { JudgeMeter } from "./judgeMeter.ts"
import { normalizeInput, placeEvidence } from "./placeRanking.ts"
import { interpretTurn, loadConditionStates, storeRawText, storeTurn, validCenter } from "./search.ts"

export const HOME_SEARCH_ALGORITHM_VERSION = "jev:direct-query-score@1"
export const HOME_SEARCH_SORT_POLICY = "jev-score-desc>distance-asc>input-order@1"
/** Jev에 보내는 후보 상한(가까운 순). 요청 비용을 예측 가능하게 한다 */
export const HOME_RANK_LIMIT = 60
/** Jev 요청 문맥: 이번 입력 + 같은 대화의 이전 입력 최대 8개 */
const HISTORY_LIMIT = 8
const SOURCES = ["OWND", "PUBLIC", "KAKAO"] as const
type Source = (typeof SOURCES)[number]

const textOrNull = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null)

function validRetrieval(v: unknown): HomeSearchReq["retrieval"] {
  const o = (v ?? {}) as Record<string, unknown>
  if (o.kakaoQueries !== undefined && !Array.isArray(o.kakaoQueries)) throw new OwndError("VALIDATION_FAILED", "retrieval.kakaoQueries는 배열이어야 해요.")
  const kakaoQueries = ((o.kakaoQueries as unknown[] | undefined) ?? []).map((q) => textOrNull(q, 100)).filter((q): q is string => !!q).slice(0, 10)
  let found: HomeSearchReq["retrieval"]["found"] = null
  if (o.found !== undefined && o.found !== null) {
    const f = o.found as Record<string, unknown>
    if (typeof f !== "object" || SOURCES.some((x) => !Number.isInteger(f[x]) || (f[x] as number) < 0 || (f[x] as number) > 100000)) throw new OwndError("VALIDATION_FAILED", "retrieval.found는 출처별 0 이상 정수여야 해요.")
    found = { OWND: f.OWND as number, PUBLIC: f.PUBLIC as number, KAKAO: f.KAKAO as number }
  }
  return { kakaoQueries, storedQuery: textOrNull(o.storedQuery, 200), sport: textOrNull(o.sport, 40), found }
}

function validRadius(v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 100) throw new OwndError("VALIDATION_FAILED", "검색 반경이 올바르지 않아요.")
  return v
}

const bySource = (places: PlaceRankInput[]): Record<Source, number> => Object.fromEntries(SOURCES.map((x) => [x, places.filter((p) => p.source === x).length])) as Record<Source, number>
/** 표시 가격 스냅샷: 0 이상 정수만(알 수 없으면 null) */
const priceOf = (p: PlaceRankInput): Money | null => (p.minPriceKrw !== null && Number.isInteger(p.minPriceKrw) && p.minPriceKrw >= 0 ? { amount: p.minPriceKrw, currency: "KRW" } : null)

/** searchKey당 검색 대화 1개(재전송·동시 요청에도 하나) */
async function ensureConversation(ctx: Ctx, userId: string, searchKey: string): Promise<string> {
  const scope = `home-conversation:${userId}`
  const hash = requestHash({ searchKey })
  const found = await ctx.repo.read((s) => findIdempotent(s, scope, searchKey, hash))
  if (found) return (found.response as { conversationId: string }).conversationId
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const conversationId = newId("conversation")
    if (!(await s.insertIgnore("idempotency", { scope, key: searchKey, requestHash: hash, response: { conversationId }, createdAt: at }))) {
      return ((await findIdempotent(s, scope, searchKey, hash))!.response as { conversationId: string }).conversationId
    }
    await s.insert("conversations", { conversationId, userId, status: "OPEN", createdAt: at, endedAt: null })
    return conversationId
  })
}

function validTurnKeys(v: unknown): string[] | null {
  if (v === undefined || v === null) return null
  if (!Array.isArray(v) || v.length > 50 || v.some((k) => typeof k !== "string" || !k || k.length > 100)) throw new OwndError("VALIDATION_FAILED", "contextTurnKeys는 50개 이하의 문자열 배열이어야 해요.")
  return v as string[]
}

export async function homeSearch(ctx: Ctx, userId: string, body: unknown, jev: JevClient): Promise<HomeSearchRes> {
  const raw = (body ?? {}) as Record<string, unknown>
  const text = textOrNull(raw.text, 500)
  if (!text) throw new OwndError("VALIDATION_FAILED", "검색 내용을 입력해 주세요.")
  const contextTurnKeys = validTurnKeys(raw.contextTurnKeys)
  const sessionId = requireString(raw.sessionId, "sessionId", { max: 100 })
  const searchKey = requireString(raw.searchKey, "searchKey", { max: 100 })
  const turnKey = requireString(raw.turnKey, "turnKey", { max: 100 })
  const executionKey = requireString(raw.executionKey, "executionKey", { max: 200 })
  const searchCenter = validCenter(raw.searchCenter)
  const radiusKm = validRadius(raw.radiusKm)
  const retrieval = validRetrieval(raw.retrieval)
  const received = normalizeInput(raw.places)
  if (!jev.rankPlaces) throw new OwndError("SERVICE_UNAVAILABLE", "홈 검색은 JEV 판단기가 필요해요.")
  await touchSession(ctx, userId, sessionId)

  const conversationId = await ensureConversation(ctx, userId, searchKey)
  const turnScope = `home-turn:${conversationId}`
  const execScope = `home-exec:${conversationId}`
  const turnHash = requestHash({ text })
  const execHash = requestHash({ turnKey, text, contextTurnKeys, searchCenter, radiusKm, retrieval, places: received })
  const receivedBySource = bySource(received)
  // 가까운 순 60곳까지 평가(거리 모르면 뒤, 같으면 입력 순서)
  const evaluated = [...received].sort((a, b) => (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY)).slice(0, HOME_RANK_LIMIT)

  const loaded = await ctx.repo.read(async (s) => {
    const conv = await mustGet(s.get("conversations", { conversationId }), "검색 대화", { conversationId })
    if (conv.userId !== userId) throw new OwndError("FORBIDDEN", "내 검색 대화만 이어갈 수 있어요.")
    if (conv.status !== "OPEN") throw new OwndError("INVALID_STATE_TRANSITION", "종료된 검색 대화예요.")
    const cached = await findIdempotent(s, execScope, executionKey, execHash)
    if (cached) return { cached: cached.response as HomeSearchRes } as const
    const turnRec = await findIdempotent(s, turnScope, turnKey, turnHash)
    // 보이는 블록의 turnKey → 턴(서버에 기록되지 못한 블록은 건너뜀)
    const contextTurnIds = contextTurnKeys
      ? new Set((await Promise.all(contextTurnKeys.map((key) => s.get("idempotency", { scope: turnScope, key })))).flatMap((r) => (r ? [(r.response as { turnId: string }).turnId] : [])))
      : null
    return {
      cached: null,
      turnId: turnRec ? (turnRec.response as { turnId: string }).turnId : null,
      contextTurnIds,
      turns: await s.find("turns", { conversationId }, { orderBy: [["seq", "asc"]] }),
      existing: await loadConditionStates(s, conversationId),
      evidence: await placeEvidence(s, evaluated),
    } as const
  })
  if (loaded.cached) return loaded.cached
  const { evidence } = loaded
  for (const p of evaluated) {
    if (p.source === "OWND" && (!p.facilityId || !evidence.has(p.facilityId))) throw new OwndError("VALIDATION_FAILED", "오운디 시설 정보를 찾을 수 없어요.", { key: p.key })
  }

  // Jev 요청 문맥 = 같은 대화의 이전 입력 + 이번 입력(마스킹). 같은 턴을 다시 실행하면 그 턴까지의 입력.
  // 앱이 보이는 블록을 보냈으면 이전 입력은 그 블록들만(블록 X로 뺀 입력 제외)
  const current: QueryTurn | null = loaded.turnId ? (loaded.turns.find((t) => t.turnId === loaded.turnId) ?? null) : null
  const prior = (current ? loaded.turns.filter((t) => t.seq < current.seq) : loaded.turns).filter((t) => !loaded.contextTurnIds || loaded.contextTurnIds.has(t.turnId))
  const requests = [...prior.slice(-HISTORY_LIMIT).map((t) => t.maskedText), current ? current.maskedText : maskPii(text)]

  const executionId = newId("execution")
  const rankMeter = new JudgeMeter("SEMANTIC_FIT", executionId)
  const rank = evaluated.length
    ? rankMeter.time(evaluated.length, async () => {
        const out = await jev.rankPlaces!({
          requests,
          places: evaluated.map((p) => {
            const ev = evidence.get(p.facilityId ?? p.key)
            return { key: p.key, description: [p.name, p.category, p.address, ev?.description].filter(Boolean).join(" · ").slice(0, 2500), distanceKm: p.distanceKm, minPriceKrw: p.minPriceKrw, facts: { sportCodes: p.sportCodes, amenities: ev?.amenities, indoor: ev?.indoor, reviewAspects: ev?.aspects } }
          }),
        })
        const scores = new Map(out.items.map((i) => [i.key, i.score]))
        if (scores.size !== evaluated.length || evaluated.some((p) => !scores.has(p.key) || !Number.isFinite(scores.get(p.key)) || scores.get(p.key)! < 0 || scores.get(p.key)! > 1)) throw new OwndError("SERVICE_UNAVAILABLE", "Jev 재정렬 응답이 누락됐어요.")
        return out
      })
    : Promise.resolve<DirectPlaceRankOutput | null>(null)
  const turn = loaded.turnId ? Promise.resolve(loaded.turnId) : recordTurn(ctx, jev, { conversationId, sessionId, turnKey, turnHash, text, searchCenter, existing: loaded.existing })
  const [rankR, turnR] = await Promise.allSettled([rank, turn])
  if (rankR.status === "rejected" || turnR.status === "rejected") {
    // 실패한 재정렬 호출도 계측에 남긴다(비용·장애 확인용). 턴은 이미 저장됐다면 그대로 둔다
    const row = rankMeter.row(nowIso(ctx))
    if (row) await ctx.repo.tx((s) => s.insert("judgeCalls", row)).catch(() => undefined)
    throw turnR.status === "rejected" ? turnR.reason : (rankR as PromiseRejectedResult).reason
  }
  const turnId = turnR.value
  const ranked = rankR.value
  const judgeVersion = ranked?.meta.judgeVersion ?? "none"
  const scores = new Map((ranked?.items ?? []).map((i) => [i.key, i.score]))
  // Jev 점수만 내림차순. 동점은 원래 후보 순서(가까운 순) 유지
  const ordered = evaluated.map((p, index) => ({ p, index, score: scores.get(p.key)! })).sort((a, b) => b.score - a.score || a.index - b.index)
  const at = nowIso(ctx)
  const candidates: PlaceCandidate[] = ordered.map(({ p, score }, i) => {
    const ev = evidence.get(p.facilityId ?? p.key)
    const listingId = p.source === "PUBLIC" && p.key.startsWith("stored:") && ev ? p.key.slice(7) : null
    const reviewSample = (ev?.aspects ?? []).reduce((sum, a) => sum + a.sample, 0)
    return {
      placeCandidateId: newId("placeCandidate"),
      executionId,
      rank: i + 1,
      source: p.source,
      facilityId: p.source === "OWND" ? p.facilityId : null,
      listingId,
      displayName: p.source === "KAKAO" ? null : p.name,
      distanceKm: p.distanceKm,
      displayPrice: priceOf(p),
      score,
      evidenceVersion: p.source === "OWND" ? `facility@${ev!.updatedAt}|reviews:${reviewSample}` : listingId ? `listing@${ev!.updatedAt}` : p.source === "KAKAO" ? "kakao:request-only" : "public:unstored",
      judgeVersion,
      exposable: true,
      createdAt: at,
    }
  })
  const res: HomeSearchRes = {
    conversationId,
    turnId,
    executionId,
    judgeVersion,
    algorithmVersion: HOME_SEARCH_ALGORITHM_VERSION,
    items: candidates.map((c, i) => ({ key: ordered[i].p.key, rank: c.rank, score: c.score, candidateId: c.placeCandidateId })),
  }
  const prices = candidates.map((c) => c.displayPrice?.amount).filter((x): x is number => x !== undefined)
  const supply: PlaceSupplySnapshot = {
    executionId,
    searchCenter,
    radiusKm,
    retrieval,
    receivedCount: received.length,
    evaluatedCount: evaluated.length,
    receivedBySource,
    evaluatedBySource: bySource(evaluated),
    priceMin: prices.length ? { amount: Math.min(...prices), currency: "KRW" } : null,
    priceMax: prices.length ? { amount: Math.max(...prices), currency: "KRW" } : null,
    priceMedian: prices.length ? { amount: medianInt(prices)!, currency: "KRW" } : null,
    snapshotAt: at,
  }

  return ctx.repo.tx(async (s) => {
    // 같은 실행 키가 동시에 들어오면 먼저 저장한 쪽의 응답을 돌려준다(실행이 둘 생기지 않음)
    if (!(await s.insertIgnore("idempotency", { scope: execScope, key: executionKey, requestHash: execHash, response: res, createdAt: at }))) {
      return (await findIdempotent(s, execScope, executionKey, execHash))!.response as HomeSearchRes
    }
    await saveExecution(s, { executionId, conversationId, turnId, userId, sessionId, at, searchCenter, resultCount: candidates.length })
    await s.insert("placeSupplySnapshots", supply)
    for (const c of candidates) await s.insert("placeCandidates", c)
    const row = rankMeter.row(at)
    if (row) await s.insert("judgeCalls", row)
    return res
  })
}

/** 턴 기록: 파서 + Jev 분류(실패하면 보류) + 조건 전이. turnKey당 1개 */
async function recordTurn(
  ctx: Ctx,
  jev: JevClient,
  input: { conversationId: string; sessionId: string; turnKey: string; turnHash: string; text: string; searchCenter: HomeSearchReq["searchCenter"]; existing: Awaited<ReturnType<typeof loadConditionStates>> },
): Promise<string> {
  const { conversationId, sessionId, turnKey, turnHash, text, searchCenter, existing } = input
  const now = ctx.clock.now()
  const it = await interpretTurn(jev, { text, ops: [], existing, searchCenter, now }, "pending")
  const rawRef = await storeRawText(ctx, conversationId, it)
  const scope = `home-turn:${conversationId}`
  return ctx.repo.tx(async (s) => {
    if (!(await s.insertIgnore("idempotency", { scope, key: turnKey, requestHash: turnHash, response: { turnId: it.turnId }, createdAt: now.toISOString() }))) {
      return ((await findIdempotent(s, scope, turnKey, turnHash))!.response as { turnId: string }).turnId
    }
    await storeTurn(s, { conversationId, sessionId, it, ops: [], at: now.toISOString(), rawRef })
    return it.turnId
  })
}

/** 실행 + 그 시점 ACTIVE 조건 버전 고정(정렬에 쓰지 않았으므로 가중치는 NULL) */
async function saveExecution(
  s: Store,
  input: { executionId: string; conversationId: string; turnId: string; userId: string; sessionId: string; at: string; searchCenter: HomeSearchReq["searchCenter"]; resultCount: number },
): Promise<void> {
  const active = (await loadConditionStates(s, input.conversationId)).filter((x) => x.version.status === "ACTIVE")
  const region = active.find((x) => x.condition.facet === "region")
  await s.insert("executions", {
    executionId: input.executionId,
    conversationId: input.conversationId,
    triggerTurnId: input.turnId,
    userId: input.userId,
    sessionId: input.sessionId,
    executedAt: input.at,
    searchLocation: input.searchCenter,
    searchRegionCode: region ? String(region.version.payload.value) : null,
    resultCount: input.resultCount,
    algorithmVersion: HOME_SEARCH_ALGORITHM_VERSION,
    sortPolicyVersion: HOME_SEARCH_SORT_POLICY,
    status: "EXECUTED",
    searchKind: "PLACE",
  })
  for (const x of active) {
    await s.insert("executionConditions", {
      executionId: input.executionId,
      conditionVersionId: x.version.conditionVersionId,
      normalizedWeight: null,
      facet: x.condition.facet,
      mode: x.version.mode,
      label: conditionLabel(x.condition.facet, x.version.payload, x.version.mode, x.version.priority),
    })
  }
}

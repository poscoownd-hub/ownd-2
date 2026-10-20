import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { SqliteRepository } from "../src/adapters/sqlite/sqliteRepository.ts"
import type { HomeSearchReq, PlaceRankInput } from "../src/contract/api.ts"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import type { ClassifyUtteranceInput, DirectPlaceRankInput, JevClient } from "../src/ports/external.ts"
import { HOME_RANK_LIMIT, HOME_SEARCH_ALGORITHM_VERSION, homeSearch } from "../src/services/homeSearch.ts"
import * as bookings from "../src/services/bookings.ts"
import { ingestEvents } from "../src/services/events.ts"
import * as metrics from "../src/services/metrics.ts"
import * as segments from "../src/services/segments.ts"
import * as search from "../src/services/search.ts"
import { upsertListings, type ListingInput } from "../src/services/publicSports.ts"
import { firstAvailableSlot, makeEnv, session, type TestEnv } from "./helpers.ts"

const META = { judgeVersion: "jev-fixture", questionSchemaVersion: "test", isDevelopment: false }

/** 실제 Jev 대신: 재정렬은 key별 점수, 분류는 "시원" 조각만 cool 선호로 */
function fakeJev(o: { score?: (key: string) => number; classify?: "ok" | "fail"; rank?: "ok" | "fail" } = {}) {
  const calls = { rank: [] as DirectPlaceRankInput[], classify: [] as ClassifyUtteranceInput[] }
  const jev: JevClient = {
    async rankPlaces(input) {
      calls.rank.push(input)
      if (o.rank === "fail") throw new OwndError("SERVICE_UNAVAILABLE", "Jev 요청이 거부됐어요(HTTP 503).")
      return { items: input.places.map((p) => ({ key: p.key, score: (o.score ?? (() => 0.5))(p.key) })), meta: META }
    },
    async classifyUtterance(input) {
      calls.classify.push(input)
      if (o.classify === "fail") throw new OwndError("SERVICE_UNAVAILABLE", "Jev 요청에 실패했어요.")
      const intents = input.fragments.filter((f) => f.includes("시원")).map((fragment) => ({ fragment, facet: "cool", dimension: "EXPERIENCE_QUALITY" as const, necessity: "PREFERRED" as const, direction: "MORE" as const, priority: "MEDIUM" as const, relation: { kind: "NEW" as const, conditionId: null }, confidence: 0.95 }))
      return { intents, meta: META }
    },
    semanticFit: async () => {
      throw new Error("홈 검색은 semanticFit을 쓰지 않는다")
    },
    judgeReview: async () => {
      throw new Error("홈 검색은 judgeReview를 쓰지 않는다")
    },
  }
  return { jev, calls }
}

const place = (key: string, o: Partial<PlaceRankInput> = {}): PlaceRankInput => ({ key, source: "KAKAO", name: key, category: "스포츠 > 테니스장", address: "서울 성동구", regionCode: null, sportCodes: [], distanceKm: 1, minPriceKrw: null, facilityId: null, ...o })

async function publicListing(env: TestEnv): Promise<string> {
  const input: ListingInput = { source: "ESHARE", externalId: "pub1", kind: "FACILITY", name: "성동 공공 테니스장", sourceCategory: "체육시설", sportCodes: ["TENNIS"], sportBasis: "fixture", address: "서울 성동구", regionCode: "SEOUL_SEONGDONG", location: { lat: 37.54, lng: 127.04 }, coordinateStatus: "SOURCE", operatorName: "성동구", agencyCode: null, phone: null, imageUrl: null, detailUrl: null, bookingUrl: null, channelId: null, connectionLevel: "INFO_ONLY", reservationMethod: null, eligibility: { residency: null, qualification: null, capacity: null, free: true, feeText: null }, dataNature: "RESOURCE_LISTING", sourceAvailabilityFlag: null, sourceUpdatedAt: null, extra: { intro: "실내 냉방 테니스장" } }
  await upsertListings(env.ctx, "ESHARE", "sports", [input], { completeSnapshot: false })
  return (await env.ctx.repo.read((s) => s.find("externalListings", { source: "ESHARE" })))[0].listingId
}

async function setup() {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const listingId = await publicListing(env)
  const places = [
    place("kakao:near", { distanceKm: 0.2 }),
    place(`stored:${env.facilityId}`, { source: "OWND", name: "테스트 테니스장", category: null, address: null, sportCodes: ["TENNIS"], distanceKm: 0.5, minPriceKrw: 20000, facilityId: env.facilityId }),
    place(`stored:${listingId}`, { source: "PUBLIC", name: "성동 공공 테니스장", category: "성동구", distanceKm: 0.8 }),
    place("kakao:far", { distanceKm: 3 }),
  ]
  return { env, sid, listingId, places }
}

const req = (sid: string, o: Partial<HomeSearchReq> & { text: string; places: PlaceRankInput[] }): HomeSearchReq => ({
  sessionId: sid,
  searchKey: "search-1",
  turnKey: "turn-1",
  executionKey: "exec-1",
  searchCenter: { lat: 37.5446, lng: 127.0447 },
  radiusKm: 5,
  retrieval: { kakaoQueries: ["테니스장"], storedQuery: null, sport: "TENNIS", found: { OWND: 1, PUBLIC: 1, KAKAO: 2 } },
  ...o,
})

test("홈 검색: Jev 점수 순서는 그대로, 대화·턴·조건·실행·장소 후보·공급 요약을 한 줄로 기록", async () => {
  const { env, sid, listingId, places } = await setup()
  const scores: Record<string, number> = { "kakao:near": 0.25, [`stored:${env.facilityId}`]: 0.9, [`stored:${listingId}`]: 0.9, "kakao:far": 0.75 }
  const { jev, calls } = fakeJev({ score: (k) => scores[k] })
  const res = await homeSearch(env.ctx, "usr_a", req(sid, { text: "성동구 테니스장 시원한 곳", places }), jev)

  // 정렬: Jev 점수 내림차순, 동점(0.9)은 가까운 순
  assert.deepEqual(res.items.map((i) => i.key), [`stored:${env.facilityId}`, `stored:${listingId}`, "kakao:far", "kakao:near"])
  assert.deepEqual(res.items.map((i) => i.rank), [1, 2, 3, 4])
  assert.equal(res.algorithmVersion, HOME_SEARCH_ALGORITHM_VERSION)
  assert.equal(res.judgeVersion, "jev-fixture")
  // Jev 요청은 이전 홈 재정렬과 같은 모양(이번 입력만, 후보는 가까운 순)
  assert.equal(calls.rank.length, 1)
  assert.deepEqual(calls.rank[0].requests, ["성동구 테니스장 시원한 곳"])
  assert.deepEqual(calls.rank[0].places.map((p) => p.key), ["kakao:near", `stored:${env.facilityId}`, `stored:${listingId}`, "kakao:far"])
  assert.ok(calls.rank[0].places[1].description.includes("깨끗하게 잘 관리된 코트"), "오운디 시설 설명 근거")
  assert.ok(calls.rank[0].places[2].description.includes("실내 냉방 테니스장"), "공공 목록 상세 근거")
  assert.equal(calls.classify.length, 1, "파서가 못 뽑은 조각만 Jev 분류")

  const db = await env.ctx.repo.read(async (s) => ({
    conversations: await s.find("conversations", { userId: "usr_a" }),
    turns: await s.find("turns", { conversationId: res.conversationId }),
    states: await search.loadConditionStates(s, res.conversationId),
    execution: await s.get("executions", { executionId: res.executionId }),
    ecs: await s.find("executionConditions", { executionId: res.executionId }),
    cands: await s.find("placeCandidates", { executionId: res.executionId }, { orderBy: [["rank", "asc"]] }),
    supply: await s.get("placeSupplySnapshots", { executionId: res.executionId }),
    judge: await s.find("judgeCalls", {}),
  }))
  assert.equal(db.conversations.length, 1)
  assert.equal(db.turns.length, 1)
  assert.equal(db.turns[0].turnId, res.turnId)
  assert.equal(db.turns[0].maskedText, "성동구 테니스장 시원한 곳")
  assert.ok(db.turns[0].rawTextRef, "마스킹 원문은 보존 기간과 함께 객체 저장소에")
  const active = db.states.filter((x) => x.version.status === "ACTIVE")
  assert.deepEqual(active.map((x) => x.condition.facet).sort(), ["cool", "region", "sport"])
  assert.equal(db.execution?.searchKind, "PLACE")
  assert.equal(db.execution?.triggerTurnId, res.turnId)
  assert.equal(db.execution?.searchRegionCode, "SEOUL_SEONGDONG")
  assert.equal(db.execution?.resultCount, 4)
  assert.deepEqual(db.ecs.map((e) => e.conditionVersionId).sort(), active.map((x) => x.version.conditionVersionId).sort(), "실행 시점 ACTIVE 조건 버전 고정")
  assert.ok(db.ecs.every((e) => e.normalizedWeight === null), "조건은 정렬에 쓰지 않았으므로 가중치 없음")
  assert.deepEqual(db.cands.map((c) => c.placeCandidateId), res.items.map((i) => i.candidateId))
  const [owned, pub, kfar] = db.cands
  assert.equal(owned.source, "OWND")
  assert.equal(owned.facilityId, env.facilityId)
  assert.deepEqual(owned.displayPrice, { amount: 20000, currency: "KRW" })
  assert.match(owned.evidenceVersion, /^facility@.+\|reviews:0$/)
  assert.equal(pub.listingId, listingId)
  assert.deepEqual(pub.displayPrice, { amount: 0, currency: "KRW" }, "공공 목록 무료 표시")
  assert.equal(kfar.source, "KAKAO")
  assert.equal(kfar.displayName, null, "카카오 장소 정보는 저장하지 않음")
  assert.equal(kfar.evidenceVersion, "kakao:request-only")
  assert.equal(db.supply?.receivedCount, 4)
  assert.deepEqual(db.supply?.evaluatedBySource, { OWND: 1, PUBLIC: 1, KAKAO: 2 })
  assert.deepEqual(db.supply?.retrieval, { kakaoQueries: ["테니스장"], storedQuery: null, sport: "TENNIS", found: { OWND: 1, PUBLIC: 1, KAKAO: 2 } })
  assert.deepEqual(db.supply?.priceMin, { amount: 0, currency: "KRW" })
  assert.ok(db.judge.some((j) => j.purpose === "SEMANTIC_FIT" && j.refId === res.executionId && j.itemCount === 4))
  assert.ok(db.judge.some((j) => j.purpose === "CLASSIFY_UTTERANCE" && j.refId === res.turnId))
})

test("홈 검색: 같은 실행 키 재전송은 같은 응답(중복 기록 없음), 같은 턴으로 중심만 바꾸면 새 턴 없이 새 실행", async () => {
  const { env, sid, places } = await setup()
  const { jev, calls } = fakeJev()
  const first = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places }), jev)
  const again = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places }), jev)
  assert.deepEqual(again, first)
  assert.equal(calls.rank.length, 1, "재전송은 Jev를 다시 부르지 않음")
  const moved = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places: places.slice(0, 2), executionKey: "exec-2", searchCenter: { lat: 37.55, lng: 127.05 } }), jev)
  assert.equal(moved.turnId, first.turnId)
  assert.notEqual(moved.executionId, first.executionId)
  assert.deepEqual(calls.rank[1].requests, ["테니스"])
  const counts = await env.ctx.repo.read(async (s) => ({ turns: await s.count("turns", { conversationId: first.conversationId }), execs: await s.count("executions", { conversationId: first.conversationId }) }))
  assert.deepEqual(counts, { turns: 1, execs: 2 })
  // 같은 키에 다른 내용은 거부
  await assert.rejects(homeSearch(env.ctx, "usr_a", req(sid, { text: "농구", places, executionKey: "exec-3" }), jev), (e: unknown) => e instanceof OwndError && e.code === "IDEMPOTENCY_MISMATCH")
})

test("홈 검색: 다음 입력은 같은 대화에 쌓이고 Jev 문맥에 이전 입력이 순서대로 들어감(미언급 조건 유지)", async () => {
  const { env, sid, places } = await setup()
  const { jev, calls } = fakeJev()
  const a = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places }), jev)
  const b = await homeSearch(env.ctx, "usr_a", req(sid, { text: "주차 되는 곳으로", places, turnKey: "turn-2", executionKey: "exec-2" }), jev)
  assert.equal(b.conversationId, a.conversationId)
  assert.deepEqual(calls.rank[1].requests, ["테니스", "주차 되는 곳으로"])
  const facets = await env.ctx.repo.read(async (s) => (await search.loadConditionStates(s, a.conversationId)).filter((x) => x.version.status === "ACTIVE").map((x) => x.condition.facet).sort())
  assert.deepEqual(facets, ["parking", "sport"])
  // 결과 상자를 닫고 다시 열면(새 searchKey) 새 대화 = 이전 입력 없음
  const c = await homeSearch(env.ctx, "usr_a", req(sid, { text: "수영장", places, searchKey: "search-2", turnKey: "turn-3", executionKey: "exec-3" }), jev)
  assert.notEqual(c.conversationId, a.conversationId)
  assert.deepEqual(calls.rank[2].requests, ["수영장"])
})

test("홈 검색: 조건 분류(Jev)가 실패해도 재정렬 결과는 그대로, 남은 조각은 해석 보류로 기록", async () => {
  const { env, sid, places } = await setup()
  const { jev } = fakeJev({ classify: "fail", score: (k) => (k === "kakao:far" ? 1 : 0) })
  const res = await homeSearch(env.ctx, "usr_a", req(sid, { text: "성동구 테니스장 시원한 곳", places }), jev)
  assert.equal(res.items[0].key, "kakao:far")
  const turn = await env.ctx.repo.read((s) => s.get("turns", { turnId: res.turnId }))
  assert.equal(turn?.interpretation, "PARTIAL")
  const judge = await env.ctx.repo.read((s) => s.find("judgeCalls", { purpose: "CLASSIFY_UTTERANCE" }))
  assert.equal(judge[0].failedCount, 1)
})

test("홈 검색: 재정렬 실패는 오류(실행 없음, 턴은 남음), 다시 시도하면 같은 턴으로 분류 없이 실행 기록", async () => {
  const { env, sid, places } = await setup()
  const broken = fakeJev({ rank: "fail" })
  await assert.rejects(homeSearch(env.ctx, "usr_a", req(sid, { text: "성동구 테니스장 시원한 곳", places }), broken.jev), (e: unknown) => e instanceof OwndError && e.code === "SERVICE_UNAVAILABLE")
  const after = await env.ctx.repo.read(async (s) => ({ turns: await s.find("turns", {}), execs: await s.count("executions", {}), judge: await s.find("judgeCalls", { purpose: "SEMANTIC_FIT" }) }))
  assert.equal(after.turns.length, 1)
  assert.equal(after.execs, 0)
  assert.equal(after.judge[0].failedCount, 1, "실패한 재정렬 호출도 계측")
  const ok = fakeJev()
  const res = await homeSearch(env.ctx, "usr_a", req(sid, { text: "성동구 테니스장 시원한 곳", places }), ok.jev)
  assert.equal(res.turnId, after.turns[0].turnId)
  assert.equal(ok.calls.classify.length, 0, "같은 턴은 다시 분류하지 않음")
  assert.deepEqual(ok.calls.rank[0].requests, ["성동구 테니스장 시원한 곳"])
})

test("홈 검색: 후보가 없으면 Jev 재정렬 없이 턴·0건 실행·공급 요약만 기록", async () => {
  const { env, sid } = await setup()
  const { jev, calls } = fakeJev()
  const res = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places: [] }), jev)
  assert.deepEqual(res.items, [])
  assert.equal(res.judgeVersion, "none")
  assert.equal(calls.rank.length, 0)
  const db = await env.ctx.repo.read(async (s) => ({ exe: await s.get("executions", { executionId: res.executionId }), supply: await s.get("placeSupplySnapshots", { executionId: res.executionId }) }))
  assert.equal(db.exe?.resultCount, 0)
  assert.equal(db.supply?.evaluatedCount, 0)
})

test("홈 검색: 가까운 60곳까지만 Jev에 보내고 그 후보만 기록", async () => {
  const { env, sid } = await setup()
  const { jev, calls } = fakeJev()
  const many = Array.from({ length: 70 }, (_, i) => place(`kakao:${i}`, { distanceKm: 70 - i }))
  const res = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places: many }), jev)
  assert.equal(calls.rank[0].places.length, HOME_RANK_LIMIT)
  assert.equal(res.items.length, HOME_RANK_LIMIT)
  assert.ok(!res.items.some((i) => i.key === "kakao:0"), "가장 먼 곳은 제외")
  const supply = await env.ctx.repo.read((s) => s.get("placeSupplySnapshots", { executionId: res.executionId }))
  assert.equal(supply?.receivedCount, 70)
  assert.equal(supply?.evaluatedCount, HOME_RANK_LIMIT)
})

test("홈 검색: 입력 검증(없는 오운디 시설·빈 입력·다른 사용자 세션)", async () => {
  const { env, sid } = await setup()
  const { jev } = fakeJev()
  await assert.rejects(homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places: [place("stored:fac_none", { source: "OWND", facilityId: "fac_none" })] }), jev), (e: unknown) => e instanceof OwndError && e.code === "VALIDATION_FAILED")
  await assert.rejects(homeSearch(env.ctx, "usr_a", req(sid, { text: "  ", places: [] }), jev), (e: unknown) => e instanceof OwndError && e.code === "VALIDATION_FAILED")
  await assert.rejects(homeSearch(env.ctx, "usr_b", req(sid, { text: "테니스", places: [] }), jev), (e: unknown) => e instanceof OwndError && e.code === "UNAUTHENTICATED")
  // 같은 searchKey라도 사용자별로 다른 대화
  const sidB = await session(env, "usr_b")
  const a = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places: [] }), jev)
  const b = await homeSearch(env.ctx, "usr_b", req(sidB, { text: "테니스", places: [] }), jev)
  assert.notEqual(a.conversationId, b.conversationId)
})

test("홈 검색 → 노출·상세·예약: 장소 후보로 이어지고, 시설 지표에는 들어가되 슬롯 공급 집계에는 섞이지 않음", async () => {
  const { env, sid, listingId, places } = await setup()
  const { jev } = fakeJev({ score: (k) => (k.startsWith("stored:") ? 0.9 : 0.1) })
  const res = await homeSearch(env.ctx, "usr_a", req(sid, { text: "성동구 테니스장 시원한 곳", places }), jev)
  const owned = res.items.find((i) => i.key === `stored:${env.facilityId}`)!
  const pub = res.items.find((i) => i.key === `stored:${listingId}`)!
  const kakao = res.items.find((i) => i.key === "kakao:far")!
  const ev = (type: "facility_impression" | "facility_viewed" | "search_results_viewed", o: { candidateId?: string | null; facilityId?: string | null; executionId?: string } = {}) => ({ eventId: newUuid(), type, sessionId: sid, executionId: o.executionId ?? res.executionId, candidateId: o.candidateId ?? null, facilityId: o.facilityId ?? null, spaceId: null, slotId: null, occurredAt: new Date().toISOString(), appVersion: "test", props: { surface: "HOME" } })
  const out = await ingestEvents(env.ctx, "usr_a", [
    ev("search_results_viewed"),
    ev("facility_impression", { candidateId: owned.candidateId }),
    ev("facility_impression", { candidateId: pub.candidateId }),
    ev("facility_impression", { candidateId: kakao.candidateId }),
    ev("facility_viewed", { candidateId: owned.candidateId, facilityId: env.facilityId }),
    ev("facility_impression", { candidateId: kakao.candidateId, facilityId: env.facilityId }),
  ])
  assert.equal(out.accepted.length, 5)
  assert.deepEqual(out.rejected.map((r) => r.reason), ["후보의 시설과 facilityId가 달라요"])
  const events = await env.ctx.repo.read((s) => s.find("events", { executionId: res.executionId, type: "facility_impression" }))
  const ownedImp = events.find((e) => e.placeCandidateId === owned.candidateId)!
  assert.equal(ownedImp.facilityId, env.facilityId, "오운디 후보 노출은 시설에 귀속")
  assert.equal(ownedImp.candidateId, null)
  assert.equal(events.find((e) => e.placeCandidateId === pub.candidateId)?.facilityId, null)

  // 예약 출처: 홈 실행 + 장소 후보(실행·시설이 맞아야)
  const slot = await firstAvailableSlot(env)
  const booking = await bookings.createBooking(env.ctx, "usr_a", { slotId: slot.slotId, partySize: 2, expectedPrice: slot.currentPrice!, sourceExecutionId: res.executionId, sourceCandidateId: owned.candidateId, channel: "SEARCH", idempotencyKey: newUuid() })
  assert.equal(booking.booking.sourceExecutionId, res.executionId)
  assert.equal(booking.booking.sourceCandidateId, null, "장소 후보는 실행·시설로 정해지므로 슬롯 후보 칸에는 넣지 않음")
  const slot2 = await firstAvailableSlot(env, 1, 1)
  await assert.rejects(bookings.createBooking(env.ctx, "usr_a", { slotId: slot2.slotId, partySize: 2, expectedPrice: slot2.currentPrice!, sourceExecutionId: res.executionId, sourceCandidateId: kakao.candidateId, channel: "SEARCH", idempotencyKey: newUuid() }), (e: unknown) => e instanceof OwndError && e.code === "VALIDATION_FAILED")

  // 시설 대시보드: 노출된 홈 실행의 조건이 수요로 보이고, 지역 슬롯 공급 집계에는 홈 실행이 없다
  const dash = await metrics.dashboard(env.ctx, "opr_t", env.facilityId, { from: env.today, to: env.today })
  assert.deepEqual(dash.exposedDemand.map((d) => d.facet).sort(), ["cool", "region", "sport"])
  assert.equal(dash.regionDemand.executions, 0)
  assert.deepEqual(await segments.recomputeSegments(env.ctx, env.today, env.today), [])
  // 슬롯 검색 화면의 실행 조회는 홈 실행을 열지 않는다
  await assert.rejects(search.getExecution(env.ctx, "usr_a", res.executionId), (e: unknown) => e instanceof OwndError && e.code === "NOT_FOUND")
})

test("기존 SQLite DB(v10 이전)는 서버 시작 시 행을 보존한 채 홈 장소 검색 컬럼·테이블이 추가된다(재실행 안전)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ownd-place-upgrade-"))
  const path = join(dir, "ownd.db")
  const env = await makeEnv({ dbPath: path })
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  const turn = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "테니스", idempotencyKey: "old-1" })
  const executionId = turn.execution!.execution.executionId
  await ingestEvents(env.ctx, "usr_a", [{ eventId: newUuid(), type: "search_results_viewed", sessionId: sid, executionId, candidateId: null, facilityId: null, spaceId: null, slotId: null, occurredAt: new Date().toISOString(), appVersion: "test", props: {} }])
  await env.repo.close()
  // v10 이전 형태로 되돌린 DB를 만든다(테스트 준비): 두 테이블에서 새 컬럼을 빼고 새 테이블을 지운다
  const raw = new DatabaseSync(path)
  raw.exec("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON; BEGIN")
  for (const [table, column] of [["search_executions", /,\s*search_kind TEXT[^\n]*/], ["analytics_events", /,\s*place_candidate_id TEXT[^\n]*/]] as const) {
    const sql = (raw.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql
    const deps = raw.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') AND sql IS NOT NULL").all(table) as Array<{ sql: string }>
    const cols = (raw.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name).filter((n) => n !== "search_kind" && n !== "place_candidate_id")
    raw.exec(sql.replace(`CREATE TABLE ${table}`, `CREATE TABLE ${table}_old`).replace(column, "\n"))
    raw.exec(`INSERT INTO ${table}_old (${cols.join(",")}) SELECT ${cols.join(",")} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_old RENAME TO ${table}`)
    for (const d of deps) raw.exec(d.sql)
  }
  raw.exec("DROP TABLE search_place_candidates; DROP TABLE place_supply_snapshots; COMMIT")
  const colsOf = (db: DatabaseSync, t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name)
  assert.ok(!colsOf(raw, "search_executions").includes("search_kind"))
  assert.ok(!colsOf(raw, "analytics_events").includes("place_candidate_id"))
  raw.close()
  // 서버 시작(저장소 열기) → 자동 추가
  const repo = new SqliteRepository(path)
  const after = new DatabaseSync(path)
  assert.ok(colsOf(after, "search_executions").includes("search_kind"))
  assert.ok(colsOf(after, "analytics_events").includes("place_candidate_id"))
  assert.deepEqual(after.prepare("SELECT search_kind FROM search_executions").all().map((r) => (r as { search_kind: string }).search_kind), ["SLOT"], "기존 실행은 예약 슬롯 검색")
  assert.equal((after.prepare("SELECT COUNT(*) AS n FROM analytics_events WHERE place_candidate_id IS NULL").get() as { n: number }).n, 1, "기존 이벤트 보존")
  assert.ok(after.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'search_place_candidates'").get())
  assert.equal((after.prepare("PRAGMA foreign_key_check").all() as unknown[]).length, 0)
  assert.equal((after.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check, "ok")
  assert.throws(() => after.prepare("UPDATE search_executions SET search_kind = 'OTHER'").run(), /CHECK/)
  after.close()
  await repo.close()
  // 다시 열어도 그대로(재실행 안전)
  const again = new SqliteRepository(path)
  assert.equal(await again.read((s) => s.count("executions", { searchKind: "SLOT" })), 1)
  await again.close()
})

test("검색 블록: 보이는 블록만 Jev 문맥에(X로 뺀 입력 제외), X는 기록하지 않음", async () => {
  const { env, sid, places } = await setup()
  const { jev, calls } = fakeJev()
  const a = await homeSearch(env.ctx, "usr_a", req(sid, { text: "테니스", places, contextTurnKeys: ["turn-1"] }), jev)
  await homeSearch(env.ctx, "usr_a", req(sid, { text: "시원한 곳", places, turnKey: "turn-2", executionKey: "exec-2", contextTurnKeys: ["turn-1", "turn-2"] }), jev)
  const c = await homeSearch(env.ctx, "usr_a", req(sid, { text: "주차 되는 곳", places, turnKey: "turn-3", executionKey: "exec-3", contextTurnKeys: ["turn-1", "turn-2", "turn-3"] }), jev)
  assert.deepEqual(calls.rank.at(-1)!.requests, ["테니스", "시원한 곳", "주차 되는 곳"])
  // '테니스' 블록 X → 남은 마지막 블록(turn-3)으로 다시 실행: 새 턴 없음, 문맥은 남은 블록만
  const x = await homeSearch(env.ctx, "usr_a", req(sid, { text: "주차 되는 곳", places, turnKey: "turn-3", executionKey: "exec-4", contextTurnKeys: ["turn-2", "turn-3"] }), jev)
  assert.deepEqual(calls.rank.at(-1)!.requests, ["시원한 곳", "주차 되는 곳"])
  assert.equal(x.turnId, c.turnId)
  assert.notEqual(x.executionId, c.executionId)
  const turns = await env.ctx.repo.read((s) => s.count("turns", { conversationId: a.conversationId }))
  assert.equal(turns, 3, "X는 턴을 만들지 않음")
  // 다음 입력도 보이는 블록만
  await homeSearch(env.ctx, "usr_a", req(sid, { text: "수영장", places, turnKey: "turn-5", executionKey: "exec-5", contextTurnKeys: ["turn-2", "turn-3", "turn-5"] }), jev)
  assert.deepEqual(calls.rank.at(-1)!.requests, ["시원한 곳", "주차 되는 곳", "수영장"])
  // 서버에 없는 블록 키는 건너뛴다, 형식이 틀리면 거부
  await homeSearch(env.ctx, "usr_a", req(sid, { text: "농구", places, turnKey: "turn-6", executionKey: "exec-6", contextTurnKeys: ["never-sent", "turn-6"] }), jev)
  assert.deepEqual(calls.rank.at(-1)!.requests, ["농구"])
  await assert.rejects(homeSearch(env.ctx, "usr_a", req(sid, { text: "농구", places, turnKey: "turn-7", executionKey: "exec-7", contextTurnKeys: "turn-1" as never }), jev), /contextTurnKeys/)
})

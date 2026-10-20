import { test } from "node:test"
import assert from "node:assert/strict"
import type { PlaceRankInput } from "../src/contract/api.ts"
import { OwndError } from "../src/contract/errors.ts"
import { orderPlaces, placeCodeFit, type PlaceRankCondition } from "../src/domain/placeRanking.ts"
import * as search from "../src/services/search.ts"
import { rankPlaces } from "../src/services/placeRanking.ts"
import { makeEnv, session } from "./helpers.ts"
import { upsertListings, type ListingInput } from "../src/services/publicSports.ts"

const place = (key: string, o: Partial<PlaceRankInput> = {}): PlaceRankInput => ({
  key,
  source: "KAKAO",
  name: key,
  category: null,
  address: null,
  regionCode: null,
  sportCodes: [],
  distanceKm: null,
  minPriceKrw: null,
  facilityId: null,
  ...o,
})
const cond = (facet: string, mode: "FILTER" | "RANK", value: unknown, extra: Partial<PlaceRankCondition> = {}): PlaceRankCondition => ({
  id: `c_${facet}`,
  facet,
  mode,
  priority: mode === "RANK" ? "MEDIUM" : null,
  payload: { op: "EQ", value: value as never },
  ...extra,
})
const rc = { priceMin: null, priceMax: null }

test("공공시설: DB 상세 근거를 사용해 후속 발화 조건으로 같은 후보 목록을 다시 정렬", async () => {
  const env = await makeEnv()
  const listing = (externalId: string, intro: string): ListingInput => ({
    source: "ESHARE", externalId, kind: "FACILITY", name: `테니스장 ${externalId}`, sourceCategory: "체육시설", sportCodes: ["TENNIS"], sportBasis: "fixture", address: "인천 연수구", regionCode: "INCHEON_YEONSU", location: { lat: 37.41, lng: 126.68 }, coordinateStatus: "SOURCE", operatorName: null, agencyCode: null, phone: null, imageUrl: null, detailUrl: null, bookingUrl: null, channelId: null, connectionLevel: "INFO_ONLY", reservationMethod: null, eligibility: { residency: null, qualification: null, capacity: null, free: null, feeText: null }, dataNature: "RESOURCE_LISTING", sourceAvailabilityFlag: null, sourceUpdatedAt: null, extra: { intro },
  })
  await upsertListings(env.ctx, "ESHARE", "sports", [listing("far", "실내 테니스장. 에어컨 냉방, 청결하게 관리하는 공간"), listing("near", "야외 테니스장")], { completeSnapshot: false })
  const rows = await env.ctx.repo.read((s) => s.find("externalListings", { source: "ESHARE" }))
  const places = rows.map((p) => place(`stored:${p.listingId}`, { source: "PUBLIC", name: p.name, sportCodes: p.sportCodes, distanceKm: p.externalId === "near" ? 0.1 : 3 }))
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "테니스장", idempotencyKey: "ev1" })
  const before = await rankPlaces(env.ctx, "usr_a", conv.conversationId, { places })
  await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "시원하고 깨끗한 실내", idempotencyKey: "ev2" })
  const after = await rankPlaces(env.ctx, "usr_a", conv.conversationId, { places })
  assert.equal(after.conditionCount, 4)
  assert.notEqual(before.items[0].key, after.items[0].key)
  assert.equal(after.items[0].key, `stored:${rows.find((r) => r.externalId === "far")!.listingId}`)
  assert.ok(after.items[0].fits.some((f) => f.facet === "cool" && f.fit !== null))
})

test("장소 전체 재정렬: 80곳 뒤에 있는 후보도 Jev 판단에서 제외하지 않음", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "깨끗한 곳", idempotencyKey: "full" })
  const places = Array.from({ length: 81 }, (_, i) => place(`kakao:${i}`, { name: i === 80 ? "청결하게 관리하는 체육시설" : "운동장", distanceKm: i / 10 }))
  const result = await rankPlaces(env.ctx, "usr_a", conv.conversationId, { places })
  assert.equal(result.items.length, 81)
  assert.equal(result.items[0].key, "kakao:80")
})

test("서비스: Jev가 판정한 의미 조건의 제외 방향을 조건 버전에 보존", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  env.ctx.judge.classifyUtterance = async (input) => ({ intents: [{ fragment: input.fragments[0], facet: "child_friendly", dimension: "EXPERIENCE_QUALITY", necessity: "PREFERRED", direction: "LESS", priority: "MEDIUM", relation: { kind: "NEW", conditionId: null }, confidence: 0.99 }], meta: { judgeVersion: "jev-test", questionSchemaVersion: "test", isDevelopment: false } })
  const result = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "어린이 시설은 제외", idempotencyKey: "negative" })
  assert.equal(result.conditions.find((c) => c.condition.facet === "child_friendly")?.version.payload.negated, true)
})

test("서비스: 시설 상태와 어린이 적합성을 별도 조건으로 누적하고 종목은 유지", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "축구장", idempotencyKey: "family1" })
  const res = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "시설 좋고 어린이 갈 수 있는 곳", idempotencyKey: "family2" })
  assert.deepEqual(res.conditions.filter((c) => c.version.status === "ACTIVE").map((c) => c.condition.facet).sort(), ["child_friendly", "facility_condition", "sport"])
})

test("장소 코드 적합도: 종목은 분류 코드 → 이름·분류 글자 → 다른 종목이면 0, 단서 없으면 null", () => {
  const futsal = cond("sport", "FILTER", "FUTSAL")
  assert.equal(placeCodeFit(place("a", { sportCodes: ["FUTSAL"] }), futsal, null, rc), 1)
  assert.equal(placeCodeFit(place("b", { name: "OO 풋살파크" }), futsal, null, rc), 1)
  assert.equal(placeCodeFit(place("c", { category: "스포츠,레저 > 테니스장" }), futsal, null, rc), 0)
  assert.equal(placeCodeFit(place("d", { name: "OO스포츠" }), futsal, null, rc), null)
})

test("장소 코드 적합도: 지역은 지역 코드 또는 주소(시·구 모두 일치), 슬롯 조건은 판단하지 않음, 의미 조건은 판단기로", () => {
  const yeonsu = cond("region", "FILTER", "INCHEON_YEONSU")
  assert.equal(placeCodeFit(place("a", { address: "인천 연수구 송도동 1" }), yeonsu, null, rc), 1)
  assert.equal(placeCodeFit(place("b", { address: "서울 강남구 역삼동 1" }), yeonsu, null, rc), 0)
  assert.equal(placeCodeFit(place("c"), yeonsu, null, rc), null)
  assert.equal(placeCodeFit(place("d"), cond("time_range", "RANK", { from: "18:00", to: "21:00" }), null, rc), null)
  assert.equal(placeCodeFit(place("e"), cond("cool", "RANK", true), null, rc), "SEMANTIC")
  assert.equal(placeCodeFit(place("f", { source: "OWND" }), cond("instant_booking", "FILTER", true), null, rc), 1)
})

test("정렬: 어긋난 FILTER는 뒤로, 맞은 FILTER는 앞으로, 근거 없는 장소는 가운데, 조건이 같으면 가까운 순·입력 순서", () => {
  const places = [place("unknown"), place("wrong"), place("match")]
  const fits = new Map([
    ["unknown", [{ conditionId: "s", facet: "sport", mode: "FILTER" as const, fit: null }]],
    ["wrong", [{ conditionId: "s", facet: "sport", mode: "FILTER" as const, fit: 0 }]],
    ["match", [{ conditionId: "s", facet: "sport", mode: "FILTER" as const, fit: 1 }]],
  ])
  assert.deepEqual(orderPlaces(places, [cond("sport", "FILTER", "FUTSAL", { id: "s" })], fits).map((r) => r.key), ["match", "unknown", "wrong"])
  assert.deepEqual(orderPlaces(places, [], new Map()).map((r) => r.key), ["unknown", "wrong", "match"])
  const near = [place("far", { distanceKm: 4 }), place("none"), place("near", { distanceKm: 0.5 })]
  assert.deepEqual(orderPlaces(near, [], new Map()).map((r) => r.key), ["near", "far", "none"])
})

test("다중 조건: 더 많이 맞은 장소가 앞, 확실히 어긋난 장소는 정보 없는 장소보다 뒤", () => {
  const conds = [cond("indoor", "RANK", true, { id: "i" }), cond("parking", "RANK", true, { id: "p" })]
  const places = [
    place("plain", { name: "OO 풋살장", distanceKm: 0.3 }),
    place("outdoor", { name: "OO 야외 풋살장", distanceKm: 0.5 }),
    place("indoor", { name: "OO 실내풋살장", distanceKm: 1 }),
    place("both", { name: "OO 실내풋살장 주차가능", distanceKm: 2 }),
  ]
  const fits = new Map(places.map((p) => [p.key, conds.map((c) => ({ conditionId: c.id, facet: c.facet, mode: c.mode, fit: placeCodeFit(p, c, null, rc) as number | null }))]))
  const ranked = orderPlaces(places, conds, fits)
  assert.deepEqual(ranked.map((r) => r.key), ["both", "indoor", "plain", "outdoor"])
  assert.deepEqual(ranked.map((r) => r.score), [1, 0.75, 0.5, 0.25])
})

test("서비스: 대화에 쌓인 조건으로 카카오·공공·오운디 장소를 함께 재정렬하고, 다른 사용자의 대화는 거부", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "풋살", idempotencyKey: "k1" })
  await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "주차 되는 곳", idempotencyKey: "k2" })
  const places = [
    place("kakao:tennis", { name: "OO 테니스장", distanceKm: 0.4 }),
    place("kakao:futsal", { name: "OO 풋살파크", distanceKm: 1.2 }),
    place("public:futsal-parking", { source: "PUBLIC", name: "주민 풋살장 주차장 완비", sportCodes: ["FUTSAL"], distanceKm: 2.5 }),
  ]
  const res = await rankPlaces(env.ctx, "usr_a", conv.conversationId, { places })
  assert.equal(res.conditionCount, 2)
  assert.deepEqual(res.items.map((i) => i.key), ["public:futsal-parking", "kakao:futsal", "kakao:tennis"])
  assert.equal(res.items.length, places.length)

  await assert.rejects(rankPlaces(env.ctx, "usr_b", conv.conversationId, { places }), (e: unknown) => e instanceof OwndError && e.code === "FORBIDDEN")
  await assert.rejects(rankPlaces(env.ctx, "usr_a", conv.conversationId, { places: [places[0], places[0]] }), (e: unknown) => e instanceof OwndError && e.code === "VALIDATION_FAILED")
})

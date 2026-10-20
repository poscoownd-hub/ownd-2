import { test } from "node:test"
import assert from "node:assert/strict"
// Node 테스트에 RN 타입 환경을 섞지 않는다. 앱 코드는 소비자 앱의 별도 typecheck로 검증한다.
const { homePlaceDetailMode, placeQueryFromTurn, placeQueryFromText } = await import(new URL("../../apps/consumer/src/components/home/homeJev.ts", import.meta.url).href)
import { makeEnv, session } from "../../packages/core/test/helpers.ts"
import { createConversation, postTurn } from "../../packages/core/src/services/search.ts"

test("홈 결과: 공공 외부 시설은 상세 시트, OWND 시설은 기존 시설 화면으로 연다", () => {
  assert.equal(homePlaceDetailMode("EXTERNAL_LISTING"), "sheet")
  assert.equal(homePlaceDetailMode("OWND_FACILITY"), "facility")
})

test("홈 단순 검색: 조건 파서 없이 후보 검색어만 정하고 원문은 그대로 보존", () => {
  const first = placeQueryFromText("축구장", null)
  const second = placeQueryFromText("어린이 가까운 곳", first)
  assert.equal(second.text, "어린이 가까운 곳")
  assert.equal(second.sport, "SOCCER")
  assert.ok(second.kakaoQueries.includes("어린이 축구장"))
  const changed = placeQueryFromText("농구장으로 바꿔줘", second)
  assert.equal(changed.sport, "BASKETBALL")
})

test("홈: 어린이 후속 조건은 일반 종목 검색과 어린이·유소년 후보 검색을 함께 수행", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await createConversation(env.ctx, "usr_a", sid)
  const first = await postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "축구장", idempotencyKey: "home1" })
  const prev = placeQueryFromTurn("축구장", first, null)
  const second = await postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "어린이", idempotencyKey: "home2" })
  const spec = placeQueryFromTurn("어린이", second, prev)
  assert.equal(spec.sport, "SOCCER")
  assert.deepEqual(spec.kakaoQueries, ["축구", "어린이 축구", "유소년 축구"])
})

const { baseEntries, isSamePublicPlace } = await import(new URL("../../apps/consumer/src/components/home/homeJev.ts", import.meta.url).href)
const { externalLinkOf } = await import(new URL("../../apps/consumer/src/lib/externalLink.ts", import.meta.url).href)

test("홈 공공 검색: '공공'은 이름 검색 대신 공공 시설만, 종목이 있으면 그 종목으로", () => {
  const only = placeQueryFromText("공공체육시설", null)
  assert.equal(only.publicOnly, true)
  assert.equal(only.storedQuery, null)
  assert.equal(only.sport, null)
  const futsal = placeQueryFromText("공공 풋살장", null)
  assert.equal(futsal.publicOnly, true)
  assert.equal(futsal.sport, "FUTSAL")
  assert.equal(placeQueryFromText("시원한 곳", futsal).publicOnly, true)
  assert.equal(placeQueryFromText("풋살장", null).publicOnly, false)
  assert.equal(placeQueryFromText("족구장", null).sport, "MULTI_SPORTS")
})

const publicPlace = (name: string, lat: number, lng: number) => ({ kind: "EXTERNAL_LISTING", id: `lst_${name}`, name, location: { lat, lng } })
const kakaoPlace = (name: string, lat: number, lng: number) => ({ id: `k_${name}`, name, lat, lng, distanceKm: 1 })

test("홈 공공 검색: 공공 시설과 같은 곳인 카카오 장소는 목록에서 뺀다(가까워도 이름이 다르면 둔다)", () => {
  const pub = publicPlace("승기사업소 테니스장", 37.4, 126.68)
  assert.equal(isSamePublicPlace(pub, kakaoPlace("승기사업소테니스장", 37.4005, 126.6802)), true)
  assert.equal(isSamePublicPlace(pub, kakaoPlace("인천환경공단 승기사업소", 37.4005, 126.6802)), true)
  assert.equal(isSamePublicPlace(pub, kakaoPlace("연수 테니스장", 37.4005, 126.6802)), false)
  assert.equal(isSamePublicPlace(pub, kakaoPlace("승기사업소 테니스장", 37.42, 126.68)), false)
  const entries = baseEntries([pub], [kakaoPlace("승기사업소 테니스장", 37.4001, 126.68), kakaoPlace("연수 테니스장", 37.4001, 126.68)])
  assert.deepEqual(entries.map((e: { key: string }) => e.key), ["stored:lst_승기사업소 테니스장", "kakao:k_연수 테니스장"])
})

const detailOf = (listing: object, channel: object | null) => ({ listing: { bookingUrl: null, detailUrl: null, ...listing }, channel })
const insiseol = { cta: { kind: "OPEN_EXTERNAL", label: "인천시설공단 통합예약에서 이 시설 보기" }, homeUrl: "https://reserve.insiseol.or.kr/" }

test("공공 상세 링크: 실제로 열리는 사이트 이름을 쓰고, 방문 접수 시설도 시설 페이지를 연다", () => {
  const eshareUrl = "https://www.eshare.go.kr/UserPortal/Upv/UprResrcFacl/index.do?rsrc_no=BA10A0016385"
  assert.deepEqual(externalLinkOf(detailOf({ bookingUrl: eshareUrl }, insiseol)), { url: eshareUrl, label: "공유누리에서 이 시설 보기" })
  assert.deepEqual(externalLinkOf(detailOf({ bookingUrl: eshareUrl }, { cta: { kind: "VISIT", label: "방문 접수" }, homeUrl: "https://www.eshare.go.kr/" })), { url: eshareUrl, label: "공유누리에서 이 시설 보기" })
  assert.deepEqual(externalLinkOf(detailOf({}, insiseol)), { url: "https://reserve.insiseol.or.kr/", label: "인천시설공단 통합예약에서 이 시설 보기" })
  assert.deepEqual(externalLinkOf(detailOf({ detailUrl: "https://www.yeonsu.go.kr/x" }, insiseol)), { url: "https://www.yeonsu.go.kr/x", label: "기관 사이트에서 보기" })
  assert.equal(externalLinkOf(detailOf({}, { cta: { kind: "CALL", label: "전화로 문의" }, homeUrl: "" })), null)
  assert.equal(externalLinkOf(detailOf({}, null)), null)
})

const { storedPlaceSector, kakaoPlaceSector } = await import(new URL("../../apps/consumer/src/components/home/homeJev.ts", import.meta.url).href)

test("공공/민간 표시: 공유누리·기관 자료와 공공 소유 시설은 공공, 체육시설업 등록 업체·민간 시설은 민간", () => {
  assert.equal(storedPlaceSector({ kind: "EXTERNAL_LISTING", source: "ESHARE" }), "공공")
  assert.equal(storedPlaceSector({ kind: "EXTERNAL_LISTING", source: "YEONSU_SPORTS_BUSINESS_API" }), "민간")
  assert.equal(storedPlaceSector({ kind: "OWND_FACILITY", ownership: "PUBLIC" }), "공공")
  assert.equal(storedPlaceSector({ kind: "OWND_FACILITY", ownership: "PRIVATE" }), "민간")
  assert.equal(kakaoPlaceSector({ name: "연수구국민체육센터" }), "공공")
  assert.equal(kakaoPlaceSector({ name: "리즈필라테스" }), "민간")
})

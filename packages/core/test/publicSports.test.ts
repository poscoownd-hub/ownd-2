// 외부 스포츠 자원(v3) 픽스처 테스트. 모두 메모리 SQLite + 가짜 fetch — 실제 네트워크·현재 DB를 쓰지 않는다.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { EshareClient, extractRows, type EshareKeys } from "../src/adapters/eshare/eshareClient.ts"
import { ExternalHttpError, requestText, type FetchLike } from "../src/adapters/http/safeHttp.ts"
import { decodeCsv, fetchSportsBusinessApi, parseCsv, rowsFromCsv } from "../src/adapters/yeonsu/sportsBusiness.ts"
import { KakaoAddressGeocoder } from "../src/adapters/kakao/kakaoLocal.ts"
import { channelForAgency, safeExternalUrl } from "../src/domain/bookingChannels.ts"
import { classifyBusiness, classifyProgram, classifySpace, sportsFromText } from "../src/domain/sportsClassifier.ts"
import { loadDotEnv, parseDotEnv, describeDotEnv } from "../src/env.ts"
import { loadProviders, maskSecrets, providerStatus, PROVIDER_ENV_KEYS, validateDataGoKrUrl } from "../src/providers.ts"
import * as facilities from "../src/services/facilities.ts"
import * as publicSports from "../src/services/publicSports.ts"
import { makeEnv, type TestEnv } from "./helpers.ts"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { addDays } from "../src/domain/time.ts"

const FIX = new URL("./fixtures/", import.meta.url)
const fixture = (name: string) => readFileSync(new URL(name, FIX), "utf8")
const KEY = "FIXTURE-KEY-ABCDEFG-1234"
const keys = (over: Partial<EshareKeys> = {}): EshareKeys => ({ sportsList: KEY, parkingList: KEY, educationList: KEY, resourceList: KEY, resourceDetail: KEY, classification: null, agency: null, ...over })

interface Call {
  url: string
  method: string
  body?: string
}
/** 공유누리 경로를 흉내 내는 가짜 fetch. overrides로 실패·형태를 바꾼다 */
function eshareFetch(over: { sportsPages?: string[]; fail?: (call: Call, n: number) => { status: number; body?: string } | "hang" | null } = {}) {
  const calls: Call[] = []
  const pages = over.sportsPages ?? [fixture("eshare-sports-page1.json"), fixture("eshare-sports-page2.json")]
  const f: FetchLike = async (url, init) => {
    const call = { url, method: init?.method ?? "GET", body: init?.body }
    calls.push(call)
    const forced = over.fail?.(call, calls.length)
    if (forced === "hang") {
      return new Promise((_res, rej) => init?.signal?.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))))
    }
    if (forced) return { ok: forced.status < 400, status: forced.status, text: async () => forced.body ?? "" }
    const u = new URL(url)
    const sent = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : {}
    const page = Number(sent.pageNo ?? "1")
    let body = '{"totalCount":0,"data":[]}'
    if (u.pathname.includes("/rsrc/list/010500/")) body = pages[page - 1] ?? '{"totalCount":0,"data":[]}'
    else if (u.pathname.includes("/rsrc/list/010700/")) body = page === 1 ? fixture("eshare-parking.json") : '{"totalCount":2,"data":[]}'
    else if (u.pathname.includes("/rsrc/list/040000/")) body = page === 1 ? fixture("eshare-education.json") : '{"totalCount":4,"data":[]}'
    else if (u.pathname.includes("/rsrc/detail/")) {
      const want: string[] = JSON.parse(init?.body ?? "{}").rsrcNoList ?? []
      const all = JSON.parse(fixture("eshare-detail.json")).data as Array<{ rsrcNo: string }>
      body = JSON.stringify({ data: all.filter((d) => want.includes(d.rsrcNo)) })
    } else if (u.pathname.match(/\/rsrc\/list\/[^/]+$/)) body = page === 1 ? fixture("eshare-resources.json") : '{"totalCount":4,"data":[]}'
    return { ok: true, status: 200, text: async () => body }
  }
  return { f, calls }
}
const client = (f: FetchLike, k = keys(), extra: Partial<ConstructorParameters<typeof EshareClient>[0]> = {}) =>
  new EshareClient({ keys: k, fetchImpl: f, pageSize: 2, sleep: async () => {}, backoffMs: 1, ...extra })

async function counts(env: TestEnv) {
  return env.ctx.repo.read(async (s) => ({
    facilities: await s.count("facilities"),
    spaces: await s.count("spaces"),
    slots: await s.count("slots"),
    slotPrices: await s.count("slotPrices"),
    bookings: await s.count("bookings"),
  }))
}

test("공유누리 체육시설: 페이지를 돌며 연수구만·필수값 있는 것만 저장, 호출 수 기록", async () => {
  const env = await makeEnv()
  const { f, calls } = eshareFetch()
  const [run] = await publicSports.syncEshare(env.ctx, client(f), { scopes: ["sports"] })
  assert.equal(run!.status, "PARTIAL", "FX-SP-002는 상세 응답에 없음 → 목록 정보만 저장하고 PARTIAL")
  assert.ok(run!.notes.some((n) => n.includes("상세 조회 실패 1건")))
  assert.equal(run!.fetched, 4) // page1 2건 + page2 유효 2건(번호 없는 1건은 skipped)
  assert.equal(run!.inserted, 3) // 남동구 1건 지역 불일치 제외
  assert.equal(run!.skipped, 2)
  const listCalls = calls.filter((c) => c.url.includes("/rsrc/list/010500/"))
  assert.equal(listCalls.length, 2, "총건수 4, 페이지 크기 2 → 2페이지")
  assert.ok(listCalls.every((c) => c.method === "POST"), "공유누리는 POST만 받는다(GET은 400)")
  assert.ok(
    listCalls.every((c) => {
      const b = JSON.parse(c.body ?? "{}")
      return b.ctpvCd === "28" && b.sggCd === "185" && !c.url.includes("?")
    }),
    "연수구 법정동 코드를 JSON 본문으로 요청",
  )
  assert.equal(run!.apiCalls, calls.length)
  const rows = await env.ctx.repo.read((s) => s.find("externalListings", { source: "ESHARE" }))
  const school = rows.find((r) => r.externalId === "FX-SP-003")!
  assert.equal(school.coordinateStatus, "MISSING", "좌표 없는 자원은 MISSING")
  assert.equal(school.location, null)
})

test("usePsblYn은 기관 표시값으로만 저장 — 슬롯·예약 재고를 만들지 않음, 자체 재고 보존", async () => {
  const env = await makeEnv()
  const before = await counts(env)
  const own = await env.ctx.repo.read((s) => s.get("facilities", { facilityId: env.facilityId }))
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), {})
  assert.deepEqual(await counts(env), before, "facilities/spaces/slots/slotPrices/bookings 수 변화 없음")
  assert.deepEqual(await env.ctx.repo.read((s) => s.get("facilities", { facilityId: env.facilityId })), own, "자체 시설 행 그대로")
  const tennis = await env.ctx.repo.read((s) => s.get("externalListings", { source: "ESHARE", externalId: "FX-SP-001" }))
  assert.equal(tennis!.sourceAvailabilityFlag, "Y")
  assert.equal(tennis!.dataNature, "SOURCE_AVAILABILITY_FLAG")
  const detail = await publicSports.externalPlaceDetail(env.ctx, tennis!.listingId)
  assert.ok(detail.dataNotes.some((n) => n.includes("실시간 슬롯)가 아니에요")), "화면 문구가 실시간 슬롯이 아님을 밝힘")
  assert.equal(detail.owndReviews, "NOT_APPLICABLE")
})

test("반복 수집 멱등: 같은 응답 두 번 → 중복 없음·동일 ID, 이름 변경 → 갱신, 사라진 항목 → MISSING_FROM_SOURCE", async () => {
  const env = await makeEnv()
  const r1 = (await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["sports"] }))[0]!
  const ids1 = (await env.ctx.repo.read((s) => s.find("externalListings", { source: "ESHARE" }))).map((l) => l.listingId).sort()
  const r2 = (await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["sports"] }))[0]!
  const ids2 = (await env.ctx.repo.read((s) => s.find("externalListings", { source: "ESHARE" }))).map((l) => l.listingId).sort()
  assert.equal(r1.inserted, 3)
  assert.equal(r2.inserted, 0)
  assert.equal(r2.unchanged, 3)
  assert.deepEqual(ids2, ids1)
  // 이름 변경 + 한 건 제거
  const p1 = JSON.parse(fixture("eshare-sports-page1.json"))
  p1.data[1].rsrcNm = "가상 동춘 체육관(리모델링)" // 상세가 없는 항목 → 목록 이름이 그대로 반영
  p1.totalCount = 2
  const r3 = (await publicSports.syncEshare(env.ctx, client(eshareFetch({ sportsPages: [JSON.stringify(p1)] }).f), { scopes: ["sports"] }))[0]!
  assert.equal(r3.updated, 1)
  assert.equal(r3.unchanged, 1)
  const renamed = await env.ctx.repo.read((s) => s.get("externalListings", { externalId: "FX-SP-002" }))
  assert.equal(renamed!.name, "가상 동춘 체육관(리모델링)")
  assert.ok(ids1.includes(renamed!.listingId), "갱신해도 listingId 유지")
  const missing = await env.ctx.repo.read((s) => s.find("externalListings", { status: "MISSING_FROM_SOURCE" }))
  assert.deepEqual(missing.map((m) => m.externalId), ["FX-SP-003"], "삭제하지 않고 표시만")
})

test("범위가 다른 수집은 서로의 항목을 '사라짐'으로 표시하지 않는다", async () => {
  const env = await makeEnv()
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["sports", "resources"] })
  const tennis = await env.ctx.repo.read((s) => s.get("externalListings", { externalId: "FX-SP-001" }))
  assert.equal(tennis!.extra.scopes, "resources,sports")
  // 체육시설 목록이 비어도 전체 자원에서 본 항목은 유지
  await publicSports.syncEshare(env.ctx, client(eshareFetch({ sportsPages: ['{"totalCount":0,"data":[]}'] }).f), { scopes: ["sports"] })
  const after = await env.ctx.repo.read((s) => s.get("externalListings", { externalId: "FX-SP-001" }))
  assert.equal(after!.status, "ACTIVE")
  assert.equal(after!.extra.scopes, "resources")
})

test("기관별 예약 경로·CTA: 공단 포털, 교육청 학교, 예약 불필요=방문, 외부 위험 URL 차단", async () => {
  const env = await makeEnv()
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), {})
  const get = (id: string) => env.ctx.repo.read((s) => s.get("externalListings", { externalId: id }))
  const tennis = (await get("FX-SP-001"))!
  assert.equal(tennis.channelId, "YSFSMC")
  assert.equal(tennis.connectionLevel, "FACILITY")
  assert.equal(tennis.bookingUrl, "https://www.ysfsmc.or.kr/")
  assert.equal(tennis.eligibility.residency, null, "주민 조건 문구를 지어내지 않음")
  assert.equal(tennis.eligibility.qualification, "연수구민 우선", "기관 주의사항 원문은 자격 문구로 분리")
  const gym = (await get("FX-SP-002"))!
  assert.equal(gym.bookingUrl, null, "허용 호스트가 아닌 예약 URL은 링크하지 않음")
  assert.equal(gym.connectionLevel, "INFO_ONLY")
  const school = (await get("FX-SP-003"))!
  assert.equal(school.channelId, "ICE_SCHOOL")
  assert.equal(school.bookingUrl, null, "returnUrl로 외부 주소를 넘기는 URL은 차단(오픈 리다이렉트)")
  assert.equal(school.connectionLevel, "PORTAL")
  const hall = (await get("FX-RS-001"))!
  assert.equal(hall.connectionLevel, "ONSITE")
  assert.equal(hall.channelId, "YEONSU_COMMUNITY_CENTER")
  const pilates = (await get("FX-ED-001"))!
  assert.equal(pilates.kind, "PROGRAM")
  assert.equal(pilates.channelId, "YEONSU_COMMUNITY_CENTER")
  const swim = (await get("FX-ED-002"))!
  assert.equal(swim.channelId, "YSFSMC_SPORTS_CENTER")
  const detail = await publicSports.externalPlaceDetail(env.ctx, tennis.listingId)
  assert.equal(detail.channel!.cta.kind, "OPEN_EXTERNAL")
  assert.ok(detail.channel!.badges.includes("로그인 필요"))
  assert.match(detail.channel!.disclaimer, /예약이 완료된 것은 아니에요/)
  const gymDetail = await publicSports.externalPlaceDetail(env.ctx, gym.listingId)
  assert.equal(gymDetail.channel!.cta.kind, "NONE")
})

test("교육·강좌: 운동 강좌만, 일반 교육·문화 제외 / 전체 자원: 스포츠 이용 가능 공간만", async () => {
  const env = await makeEnv()
  const runs = await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["education", "resources"] })
  const all = await env.ctx.repo.read((s) => s.find("externalListings", {}))
  const names = all.map((l) => l.name).sort()
  assert.ok(names.includes("아침 필라테스 교실") && names.includes("어르신 수영 강좌"))
  assert.ok(!names.includes("가정 요리 교실") && !names.includes("생활영어 강좌"))
  assert.ok(names.includes("가상 주민센터 다목적 강당") && names.includes("가상 문화센터 탁구장"))
  assert.ok(!names.includes("가상 구청 소회의실"))
  assert.deepEqual(all.find((l) => l.name === "어르신 수영 강좌")!.sportCodes, ["SWIMMING"])
  assert.deepEqual(all.find((l) => l.name === "가상 문화센터 탁구장")!.sportCodes, ["TABLE_TENNIS"])
  assert.equal(runs.find((r) => r.scope === "education")!.skipped, 2)
})

test("주차장 목록: 시설 상세의 주변 공유 주차장(1.5km 이내, 거리순)", async () => {
  const env = await makeEnv()
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["sports", "parking"] })
  const tennis = await env.ctx.repo.read((s) => s.get("externalListings", { externalId: "FX-SP-001" }))
  const d = await publicSports.externalPlaceDetail(env.ctx, tennis!.listingId)
  assert.deepEqual(d.nearbyParking.map((p) => p.name), ["가상 연수 공영주차장"], "먼 주차장 제외")
  assert.equal(d.nearbyParking[0]!.free, true)
  const near = await publicSports.nearbyParking(env.ctx, { lat: 37.4102, lng: 126.6801 }, 1)
  assert.equal(near.items.length, 1)
  const placesRes = await publicSports.places(env.ctx, { region: "INCHEON_YEONSU" })
  assert.ok(!placesRes.items.some((p) => p.kind === "EXTERNAL_LISTING" && p.listingKind === "PARKING"), "주차장은 기본 검색에 섞지 않음")
})

test("내 위치 주변 시설은 선택 지역에 묶이지 않고 반경 안의 오운디·공공 시설만 표시", async () => {
  const env = await makeEnv()
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["sports"] })
  await facilities.updateFacility(env.ctx, "opr_t", env.facilityId, {
    location: { lat: 37.4103, lng: 126.6804 },
    regionCode: "INCHEON_YEONSU",
    regionLabel: "연수구",
    reason: "위치 검색 회귀 테스트",
  })
  const center = { lat: 37.4102, lng: 126.6801 }
  const all = await publicSports.places(env.ctx, { lat: center.lat, lng: center.lng })
  const expected = all.items.filter((x) => x.distanceKm !== null && x.distanceKm! <= 0.5).map((x) => x.id).sort()
  const result = await publicSports.places(env.ctx, { ...center, radiusKm: 0.5 })
  assert.ok(expected.length < all.items.length, "반경 밖 또는 위치 미상 항목이 있어야 한다")
  assert.deepEqual(result.items.map((x) => x.id).sort(), expected)
  assert.ok(result.items.some((x) => x.kind === "OWND_FACILITY"), "내 위치 반경 안의 민간 예약 시설 포함")
  assert.ok(result.items.some((x) => x.kind === "EXTERNAL_LISTING"), "내 위치 반경 안의 공공 시설 포함")
})

test("실패 처리: 5xx 재시도 후 성공, 401은 재시도 없이 실패(키 가림), 시간 초과, 알 수 없는 응답 형태", async () => {
  const env = await makeEnv()
  const a = eshareFetch({ fail: (_c, n) => (n === 1 ? { status: 503 } : null) })
  const [ok] = await publicSports.syncEshare(env.ctx, client(a.f), { scopes: ["sports"], withDetails: false })
  assert.equal(ok!.status, "SUCCEEDED")
  assert.equal(a.calls.length, 3, "실패 1 + 페이지 2")
  // 401: 재시도 안 함, 오류에 키 원문 없음
  const b = eshareFetch({ fail: () => ({ status: 401 }) })
  const [unauth] = await publicSports.syncEshare(env.ctx, client(b.f), { scopes: ["parking"], withDetails: false })
  assert.equal(unauth!.status, "FAILED")
  assert.equal(b.calls.length, 1)
  assert.ok(!unauth!.error!.includes(KEY), "오류 메시지에 키 원문 없음")
  assert.match(unauth!.error!, /401/)
  // 시간 초과(재시도까지 모두)
  const c = eshareFetch({ fail: () => "hang" })
  const [timeout] = await publicSports.syncEshare(env.ctx, client(c.f, keys(), { timeoutMs: 20, retries: 1 }), { scopes: ["education"], withDetails: false })
  assert.equal(timeout!.status, "FAILED")
  assert.match(timeout!.error!, /TIMEOUT/)
  // 형태를 알 수 없는 응답은 빈 결과로 둔갑하지 않고 실패
  const d = eshareFetch({ fail: () => ({ status: 200, body: '{"weird":{"shape":true}}' }) })
  const [bad] = await publicSports.syncEshare(env.ctx, client(d.f), { scopes: ["sports"] })
  assert.equal(bad!.status, "FAILED")
  assert.match(bad!.error!, /BAD_RESPONSE/)
  // 상세 실패는 목록만으로 PARTIAL
  const e = eshareFetch({ fail: (call) => (call.url.includes("/rsrc/detail/") ? { status: 500 } : null) })
  const [partial] = await publicSports.syncEshare(env.ctx, client(e.f), { scopes: ["sports"] })
  assert.equal(partial!.status, "PARTIAL")
})

test("키 없음: 외부 호출 없이 NOT_CONFIGURED 기록, 제공자 상태는 비밀값 없이 disabled", async () => {
  const env = await makeEnv()
  const { f, calls } = eshareFetch()
  const runs = await publicSports.syncEshare(env.ctx, client(f, keys({ sportsList: null, parkingList: null })), { scopes: ["sports", "parking"] })
  assert.deepEqual(runs.map((r) => r.status), ["NOT_CONFIGURED", "NOT_CONFIGURED"])
  assert.equal(calls.length, 0)
  const nullClientRuns = await publicSports.syncEshare(env.ctx, null, { scopes: ["sports"] })
  assert.equal(nullClientRuns[0]!.status, "NOT_CONFIGURED")
  const p = loadProviders({})
  const st = JSON.stringify(providerStatus(p))
  assert.ok(Object.values(providerStatus(p).eshare).every((i) => i.state === "disabled"))
  assert.equal(p.kakaoJavascript.key, null)
  assert.equal(providerStatus(p).kakaoNative.state, "disabled")
  const withKey = loadProviders({ KAKAO_MAPS_REST_API_KEY: "SERVER-SECRET-123456", EXPO_PUBLIC_KAKAO_MAPS_NATIVE_APP_KEY: "NATIVE-SECRET-654321", OWND_ESHARE_SPORTS_LIST_API_KEY: KEY })
  const shown = JSON.stringify(providerStatus(withKey))
  assert.ok(!shown.includes("SERVER-SECRET-123456") && !shown.includes("NATIVE-SECRET-654321") && !shown.includes(KEY), "상태 요약에 키 원문 없음")
  assert.equal(providerStatus(withKey).kakaoRest.state, "configured")
  assert.equal(providerStatus(withKey).kakaoNative.state, "configured")
  assert.ok(!JSON.stringify(withKey.kakaoNative).includes("NATIVE-SECRET-654321"), "네이티브 키 값은 설정 객체에도 들고 있지 않음")
  void st
})

test("URL 키 마스킹·외부 URL 허용 목록·data.go.kr 주소 검사", () => {
  const url = `https://www.eshare.go.kr/eshare-openapi/rsrc/list/010500/${KEY}?pageNo=1&serviceKey=abc123def`
  const m = maskSecrets(url, [KEY])
  assert.ok(!m.includes(KEY) && !m.includes("abc123def"))
  assert.equal(safeExternalUrl("javascript:alert(1)"), null)
  assert.equal(safeExternalUrl("https://user:pw@www.ysfsmc.or.kr/"), null)
  assert.equal(safeExternalUrl("https://www.ysfsmc.or.kr.evil.com/"), null)
  assert.equal(safeExternalUrl("http://www.eshare.go.kr/x"), "https://www.eshare.go.kr/x", "허용 호스트의 http는 https로 올림")
  assert.equal(safeExternalUrl("https://www.yeonsu.go.kr/edu/?next=//evil.com"), null)
  assert.equal(validateDataGoKrUrl("http://apis.data.go.kr/x").ok, false)
  assert.equal(validateDataGoKrUrl("https://example.com/x").ok, false)
  assert.equal(validateDataGoKrUrl("https://api.odcloud.kr/api/15065468/v1/uddi:x?serviceKey=abc").ok, false)
  assert.equal(validateDataGoKrUrl("https://api.odcloud.kr/api/15065468/v1/uddi:x").ok, true)
  assert.equal(channelForAgency("연수구시설안전관리공단")!.channelId, "YSFSMC")
})

test("연수구 체육시설업 CSV: 따옴표·CRLF·EUC-KR, 업종→종목, 비체육 업종·누락 제외, 등록현황=INFO_ONLY, 재가져오기 멱등", async () => {
  const env = await makeEnv()
  const text = fixture("yeonsu-sports-business.csv")
  // EUC-KR 바이트로 바꿔도 같은 결과
  const euc = decodeCsv(new Uint8Array(Buffer.from(new TextEncoder().encode(text)))).text
  assert.equal(euc, text)
  assert.deepEqual(parseCsv('a,"b,""c""",d\r\n1,2,3\n')[0], ["a", 'b,"c"', "d"])
  const parsed = rowsFromCsv(text)
  assert.equal(parsed.rows.length, 5)
  assert.deepEqual(parsed.skipped, [{ line: 7, reason: "상호 누락" }])
  assert.equal(parsed.rows[3]!.name, '가상 "큐" 당구장')
  assert.throws(() => rowsFromCsv("번호,이름\n1,x\n"), ExternalHttpError)
  const before = await counts(env)
  const run = await publicSports.importSportsBusiness(env.ctx, parsed.rows, { source: "YEONSU_SPORTS_BUSINESS_CSV", scope: "csv:fixture", sourceUpdatedAt: "2026-05-29", parseSkipped: parsed.skipped.length })
  assert.equal(run.inserted, 4, "노래연습장업 제외")
  assert.equal(run.skipped, 2)
  const rows = await env.ctx.repo.read((s) => s.find("externalListings", { source: "YEONSU_SPORTS_BUSINESS_CSV" }))
  const byName = new Map(rows.map((r) => [r.name, r]))
  assert.deepEqual(byName.get("가상 피트니스")!.sportCodes, ["GYM"])
  assert.deepEqual(byName.get("가상 골프클럽")!.sportCodes, ["GOLF"])
  assert.deepEqual(byName.get("가상 태권도장")!.sportCodes, ["MARTIAL_ARTS"])
  for (const r of rows) {
    assert.equal(r.connectionLevel, "INFO_ONLY")
    assert.equal(r.dataNature, "REGISTRATION_STATUS")
    assert.equal(r.coordinateStatus, "MISSING")
    assert.equal(r.bookingUrl, null)
  }
  const again = await publicSports.importSportsBusiness(env.ctx, parsed.rows, { source: "YEONSU_SPORTS_BUSINESS_CSV", scope: "csv:fixture", sourceUpdatedAt: "2026-05-29" })
  assert.equal(again.inserted, 0)
  assert.equal(again.unchanged, 4)
  assert.deepEqual(await counts(env), before, "자체 재고 불변")
  const d = await publicSports.externalPlaceDetail(env.ctx, byName.get("가상 피트니스")!.listingId)
  assert.ok(d.dataNotes[0]!.includes("현재 영업") || d.dataNotes[0]!.includes("영업 중인지"))
  assert.equal(d.channel!.cta.kind, "CALL")
})

test("data.go.kr 자동 API: 주입된 주소만 사용·키 분리·페이지 처리, 형식 불명 응답은 실패", async () => {
  const seen: string[] = []
  const f: FetchLike = async (url) => {
    seen.push(url)
    const page = Number(new URL(url).searchParams.get("page"))
    const data = page === 1 ? [{ 연번: 1, 업종: "수영장업", 상호: "가상 수영장", "시설주소(도로명)": "인천광역시 연수구 가상로 31", 시설전화번호: "" }, { 연번: 2, 업종: "체력단련장업", 상호: "", "시설주소(도로명)": "x" }] : []
    return { ok: true, status: 200, text: async () => JSON.stringify({ page, perPage: 2, totalCount: 2, currentCount: data.length, data }) }
  }
  const r = await fetchSportsBusinessApi({ url: "https://api.odcloud.kr/api/15065468/v1/uddi:fixture", serviceKey: KEY, fetchImpl: f, perPage: 2 })
  assert.equal(r.rows.length, 1)
  assert.equal(r.skipped, 1)
  assert.ok(seen[0]!.startsWith("https://api.odcloud.kr/api/15065468/v1/uddi:fixture?"))
  await assert.rejects(fetchSportsBusinessApi({ url: "https://evil.example.com/api", serviceKey: KEY, fetchImpl: f }), /data.go.kr/)
  const bad: FetchLike = async () => ({ ok: true, status: 200, text: async () => '{"rows":[]}' })
  await assert.rejects(fetchSportsBusinessApi({ url: "https://api.odcloud.kr/api/x", serviceKey: KEY, fetchImpl: bad }), /data 배열/)
})

test("자체 시설과 중복 의심 → 병합 후보만 기록(덮어쓰기 없음), 사장님 확인 API", async () => {
  const env = await makeEnv()
  const all = { open: "06:00", close: "22:00" }
  const f = await facilities.createFacility(env.ctx, "opr_t", {
    name: "가상 연수 테니스장",
    ownership: "PRIVATE",
    address: "인천광역시 연수구 가상로 1",
    regionCode: "INCHEON_YEONSU",
    regionLabel: "연수구",
    location: { lat: 37.41021, lng: 126.68012 },
    sports: ["TENNIS"],
    description: "파트너 자체 등록",
    parkingInfo: "",
    amenities: [],
    imageKeys: [],
    externalBookingUrl: null,
    operatingHours: { "0": all, "1": all, "2": all, "3": all, "4": all, "5": all, "6": all },
  })
  const beforeRow = await env.ctx.repo.read((s) => s.get("facilities", { facilityId: f.facilityId }))
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["sports"] })
  const l = await env.ctx.repo.read((s) => s.get("externalListings", { externalId: "FX-SP-001" }))
  assert.equal(l!.mergeState, "CANDIDATE")
  assert.deepEqual(l!.mergeCandidateFacilityIds, [f.facilityId])
  assert.deepEqual(await env.ctx.repo.read((s) => s.get("facilities", { facilityId: f.facilityId })), beforeRow)
  const m = await publicSports.ownerExternalMatches(env.ctx, f.facilityId)
  assert.equal(m.items.length, 1)
  assert.equal(m.items[0]!.source, "ESHARE")
})

test("민간 파트너 등록·변경 → 소비자 통합 검색(DIRECT_SLOT)에 반영, 외부 자원과 구분", async () => {
  const env = await makeEnv()
  await publicSports.syncEshare(env.ctx, client(eshareFetch().f), { scopes: ["resources"] })
  const all = { open: "08:00", close: "22:00" }
  const f = await facilities.createFacility(env.ctx, "opr_t", {
    name: "파트너 송도 탁구클럽",
    ownership: "PRIVATE",
    address: "인천광역시 연수구 가상로 40",
    regionCode: "INCHEON_YEONSU",
    regionLabel: "연수구 송도동",
    location: { lat: 37.39, lng: 126.65 },
    sports: ["TABLE_TENNIS"],
    description: "탁구대 6대",
    parkingInfo: "건물 주차",
    amenities: ["PARKING"],
    imageKeys: [],
    externalBookingUrl: null,
    operatingHours: { "0": all, "1": all, "2": all, "3": all, "4": all, "5": all, "6": all },
  })
  const sp = await facilities.createSpace(env.ctx, "opr_t", f.facilityId, { name: "탁구대 1", sport: "TABLE_TENNIS", capacity: 4, indoor: true, attributes: {} })
  await facilities.generateSlots(env.ctx, "opr_t", sp.spaceId, { fromDate: addDays(env.today, 1), toDate: addDays(env.today, 1), startTimes: ["19:00"], durationMinutes: 60, price: { amount: 8000, currency: "KRW" } })
  const r1 = await publicSports.places(env.ctx, { region: "INCHEON_YEONSU", sport: "TABLE_TENNIS" })
  assert.equal(r1.items[0]!.kind, "OWND_FACILITY", "오운디 예약 가능 시설이 먼저")
  assert.equal(r1.items[0]!.connectionLevel, "DIRECT_SLOT")
  assert.equal(r1.items[0]!.kind === "OWND_FACILITY" && r1.items[0]!.minPriceKrw, 8000)
  const ext = r1.items.find((p) => p.kind === "EXTERNAL_LISTING")!
  assert.equal(ext.name, "가상 문화센터 탁구장")
  assert.equal(ext.kind === "EXTERNAL_LISTING" && ext.owndReviews, "NOT_APPLICABLE")
  await facilities.updateFacility(env.ctx, "opr_t", f.facilityId, { name: "파트너 송도 탁구클럽 2호점", reason: "상호 변경" })
  const r2 = await publicSports.places(env.ctx, { region: "INCHEON_YEONSU", sport: "TABLE_TENNIS" })
  assert.equal(r2.items[0]!.name, "파트너 송도 탁구클럽 2호점")
  assert.equal(r2.regionSupported, true)
})

test("분류기: 미니축구는 풋살만, 체육시설업 업종 표, 강좌 혼재 판단 보류", () => {
  assert.deepEqual(sportsFromText("미니축구 구장"), ["FUTSAL"])
  assert.deepEqual(sportsFromText("축구장과 배드민턴장"), ["BADMINTON", "SOCCER"])
  assert.equal(classifyBusiness("노래연습장업", "x").include, false)
  assert.deepEqual(classifyBusiness("수영장업", "x").sportCodes, ["SWIMMING"])
  assert.equal(classifyProgram("요가와 요리 클래스").include, false)
  assert.equal(classifyProgram("환경운동 교육").include, false)
  assert.equal(classifySpace("대회의실", "회의").include, false)
  assert.match(classifySpace("구민회관 강당", null).basis, /추정/)
})

test("루트 .env 로딩: 프로세스 환경 우선, 요약에 값 없음, .env.example과 변수명 일치", () => {
  const dir = mkdtempSync(join(tmpdir(), "ownd-env-"))
  const path = join(dir, ".env")
  writeFileSync(path, ['# 주석', 'OWND_ESHARE_SPORTS_LIST_API_KEY="from-file-key-1234"', "KAKAO_MAPS_REST_API_KEY=file-server-key-9999 # 끝 주석", "BAD LINE", "export PORT=9999"].join("\n"))
  const env: NodeJS.ProcessEnv = { PORT: "8787" }
  const r = loadDotEnv({ path, env })
  assert.equal(env.OWND_ESHARE_SPORTS_LIST_API_KEY, "from-file-key-1234")
  assert.equal(env.KAKAO_MAPS_REST_API_KEY, "file-server-key-9999")
  assert.equal(env.PORT, "8787", "프로세스 환경 우선")
  assert.deepEqual(r.invalidLines, [4])
  const summary = describeDotEnv(r)
  assert.ok(!summary.includes("from-file-key") && !summary.includes("file-server-key"))
  assert.deepEqual(parseDotEnv("A='x # y'").entries, [["A", "x # y"]])
  // .env.example ↔ 코드 변수명
  const example = readFileSync(new URL("../../../.env.example", import.meta.url), "utf8")
  const exampleKeys = new Set(parseDotEnv(example).entries.map(([k]) => k))
  for (const k of PROVIDER_ENV_KEYS) assert.ok(exampleKeys.has(k), `.env.example에 ${k} 없음`)
  const providerish = [...exampleKeys].filter((k) => /^(OWND_ESHARE_|OWND_DATA_GO_KR|OWND_YEONSU_|KAKAO_MAPS_|EXPO_PUBLIC_KAKAO_MAPS_)/.test(k))
  for (const k of providerish) assert.ok((PROVIDER_ENV_KEYS as readonly string[]).includes(k), `코드가 읽지 않는 제공자 변수: ${k}`)
})

test("카카오 주소 검색 어댑터: 키는 KakaoAK 헤더에만, x=경도·y=위도 문자열, 모호·지역 단위는 좌표로 쓰지 않음", async () => {
  const RKEY = "KKEY-FIXTURE-0001"
  const calls: Array<{ url: string; headers?: Record<string, string> }> = []
  const doc = (over: Record<string, unknown>) => ({ address_name: "인천 연수구 가상동 1", address_type: "REGION_ADDR", x: "126.68", y: "37.41", road_address: { address_name: "인천 연수구 가상로 1" }, ...over })
  const responses: Record<string, unknown> = {
    "연수구 가상로 1": { meta: { total_count: 1 }, documents: [doc({ address_type: "ROAD_ADDR" })] },
    "없는 주소": { meta: { total_count: 0 }, documents: [] },
    "중앙동 1": { meta: { total_count: 2 }, documents: [doc({}), doc({ x: "127.1", y: "35.1" })] },
    "연수구": { meta: { total_count: 1 }, documents: [doc({ address_type: "REGION", road_address: null })] },
    "깨진 좌표": { meta: { total_count: 1 }, documents: [doc({ x: "", y: "abc" })] },
  }
  const g = new KakaoAddressGeocoder(RKEY, async (url, init) => {
    calls.push({ url, headers: init?.headers })
    const q = new URL(url).searchParams.get("query")!
    if (q === "권한 없음") return { ok: false, status: 401, text: async () => JSON.stringify({ errorType: "AccessDeniedError", message: "x" }) }
    if (q === "봉투 이상") return { ok: true, status: 200, text: async () => JSON.stringify({ meta: {} }) }
    return { ok: true, status: 200, text: async () => JSON.stringify(responses[q]) }
  })
  assert.deepEqual(await g.geocode("연수구 가상로 1"), { location: { lat: 37.41, lng: 126.68 }, formattedAddress: "인천 연수구 가상로 1" })
  const first = new URL(calls[0]!.url)
  assert.equal(first.origin + first.pathname, "https://dapi.kakao.com/v2/local/search/address.json")
  assert.equal(first.searchParams.get("analyze_type"), "exact")
  assert.equal(calls[0]!.headers?.Authorization, `KakaoAK ${RKEY}`)
  assert.ok(calls.every((c) => !c.url.includes(RKEY)), "키는 URL에 넣지 않음")
  assert.equal(await g.geocode("없는 주소"), null)
  assert.equal(await g.geocode("중앙동 1"), null, "여러 곳이면 추측하지 않음")
  assert.equal(await g.geocode("연수구"), null, "지역 중심점은 시설 좌표로 쓰지 않음")
  assert.equal(await g.geocode("깨진 좌표"), null)
  await assert.rejects(g.geocode("권한 없음"), (e: ExternalHttpError) => e.status === 401 && !e.message.includes(RKEY))
  await assert.rejects(g.geocode("봉투 이상"), (e: ExternalHttpError) => e.code === "BAD_RESPONSE")
  assert.throws(() => new KakaoAddressGeocoder(""), ExternalHttpError)
  assert.deepEqual(extractRows({ response: { body: { totalCount: 1, items: { item: { rsrcNo: "A", rsrcNm: "B" } } } } })!.rows, [{ rsrcNo: "A", rsrcNm: "B" }])
  assert.equal(extractRows({ nope: 1 }), null)
  assert.deepEqual(extractRows({ totalCount: 0 }), { rows: [], total: 0 })
  await assert.rejects(requestText("https://x.invalid/", {}, { fetchImpl: async () => ({ ok: false, status: 404, text: async () => "" }), retries: 3 }), (e: ExternalHttpError) => e.status === 404)
})

test("기관 HTML 안내문(공유누리 atpn)은 사람이 읽는 문장만 남긴다", async () => {
  const { plainText } = await import("../src/services/publicSports.ts")
  const word = '<!--StartFragment--><p class="0" style="line-height: 120%;"><span style="font-family: 굴림;">사용료를 신청시간기준 </span><span>24시간 안에 결제하지 않을시 자동 취소 됩니다.</span></p><p>천재지변&nbsp;&amp; 전액 환불</p>'
  assert.equal(plainText(word, 200), "사용료를 신청시간기준 24시간 안에 결제하지 않을시 자동 취소 됩니다.\n천재지변 & 전액 환불")
  assert.equal(plainText("<p>정기휴장: 매주 월요일<br>전용사용 문의: 032-821-5721<br></p>", 200), "정기휴장: 매주 월요일\n전용사용 문의: 032-821-5721")
  assert.equal(plainText('<div style=""><div></div></div><p><br></p>', 200), null)
  // 길면 문장 끝에서 자르고, 잘린 태그 조각을 남기지 않는다
  const long = plainText("<li>첫 문장은 여기서 끝납니다.</li><li>둘째 문장이 아주 길게 이어져서 상한을 넘어갑니다 그래서 잘려야 합니다</li><b", 30)
  assert.equal(long, "첫 문장은 여기서 끝납니다.")
  assert.ok(!/[<>]/.test(plainText("<li>짧음</li><b", 200)!))
})

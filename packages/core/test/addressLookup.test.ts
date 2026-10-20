// 주소 → 좌표 후보: 카카오 로컬 REST 어댑터(가짜 fetch), 서비스 검증, VPC 밖 주소 검색 함수(토큰 필수·fail closed·키 비노출)
import { test } from "node:test"
import assert from "node:assert/strict"
import { KakaoAddressSearch } from "../src/adapters/kakao/kakaoLocal.ts"
import { lookupAddress } from "../src/services/addressLookup.ts"
import { OwndError } from "../src/contract/errors.ts"
import { ADDRESS_LOOKUP_PATH, handleAddressLookup } from "../../../server/src/addressLookupLambda.ts"
import { CERT_A, KID_A, TEST_PROJECT, signToken } from "./firebaseTestToken.ts"

const SECRET = "kakao-rest-test-key-not-real"
const docs = {
  documents: [
    { address_name: "서울 성동구 성수동1가 1", address_type: "REGION_ADDR", x: "127.0447", y: "37.5446", road_address: { address_name: "서울 성동구 왕십리로 1" } },
    { address_name: "서울 성동구", address_type: "REGION", x: "127.03", y: "37.56", road_address: null },
    { address_name: "좌표 없음", address_type: "ROAD_ADDR", x: "", y: "" },
  ],
}
function fakeFetch(seen: Array<{ url: string; auth: string | null }>, body: unknown = docs, status = 200) {
  return (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") })
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  }) as never
}

test("카카오 주소 후보: similar·최대 5개, 키는 헤더로만, 좌표 없는 문서 제외, 정밀도 BUILDING/AREA", async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const r = await lookupAddress(new KakaoAddressSearch(SECRET, fakeFetch(seen)), "  서울 성동구   왕십리로 1 ")
  assert.equal(r.query, "서울 성동구 왕십리로 1")
  assert.equal(r.items.length, 2)
  assert.deepEqual(r.items[0], { address: "서울 성동구 성수동1가 1", roadAddress: "서울 성동구 왕십리로 1", location: { lat: 37.5446, lng: 127.0447 }, precision: "BUILDING" })
  assert.equal(r.items[1]!.precision, "AREA")
  assert.equal(seen.length, 1)
  assert.match(seen[0]!.url, /analyze_type=similar/)
  assert.ok(!seen[0]!.url.includes(SECRET), "키는 URL에 없음")
  assert.equal(seen[0]!.auth, `KakaoAK ${SECRET}`)
  assert.ok(!JSON.stringify(r).includes(SECRET))
})

test("주소 검색 서비스: 짧은·긴·제어문자 질의 거절, 키 없으면 501(EXTERNAL_NOT_CONNECTED), 카카오 오류는 503(키 비노출)", async () => {
  for (const q of ["a", "x".repeat(101), "서울\u0000성동", null]) await assert.rejects(lookupAddress(null, q), (e: unknown) => e instanceof OwndError && e.code === "VALIDATION_FAILED")
  await assert.rejects(lookupAddress(null, "서울 성동구"), (e: unknown) => e instanceof OwndError && e.code === "EXTERNAL_NOT_CONNECTED")
  await assert.rejects(lookupAddress(new KakaoAddressSearch(SECRET, fakeFetch([], { msg: "bad" }, 401)), "서울 성동구"), (e: unknown) => e instanceof OwndError && e.code === "SERVICE_UNAVAILABLE" && !JSON.stringify(e.toJSON()).includes(SECRET))
})

test("VPC 밖 주소 검색 함수: 경로·메서드 한정, Firebase 토큰 필수(위조·다른 프로젝트 거절), 인증서 없으면 503, 정상 200", async () => {
  const seen: Array<{ url: string; auth: string | null }> = []
  const okCerts = { certs: async () => ({ [KID_A]: CERT_A }) }
  const deps = { projectId: TEST_PROJECT, certs: okCerts, search: new KakaoAddressSearch(SECRET, fakeFetch(seen)) }
  const ev = (o: { path?: string; method?: string; auth?: string; qs?: string } = {}) => ({
    rawPath: o.path ?? ADDRESS_LOOKUP_PATH,
    rawQueryString: o.qs ?? `query=${encodeURIComponent("서울 성동구 왕십리로 1")}`,
    headers: o.auth === undefined ? { authorization: `Bearer ${signToken()}` } : o.auth ? { authorization: o.auth } : {},
    requestContext: { http: { method: o.method ?? "GET" } },
  })
  const ok = await handleAddressLookup(ev(), deps)
  assert.equal(ok.statusCode, 200)
  assert.equal(JSON.parse(ok.body).items.length, 2)
  assert.ok(!ok.body.includes(SECRET))
  assert.equal((await handleAddressLookup(ev({ path: "/api/owner/facilities" }), deps)).statusCode, 404)
  assert.equal((await handleAddressLookup(ev({ method: "POST" }), deps)).statusCode, 404)
  assert.equal((await handleAddressLookup(ev({ auth: "" }), deps)).statusCode, 401)
  assert.equal((await handleAddressLookup(ev({ auth: `Bearer ${signToken({ project: "other-project" })}` }), deps)).statusCode, 401)
  const forged = signToken().replace(/\.[^.]+$/, ".AAAA")
  assert.equal((await handleAddressLookup(ev({ auth: `Bearer ${forged}aaaaaaaaaaaaaaaaaaaa` }), deps)).statusCode, 401)
  const noCerts = { certs: async () => { throw new OwndError("SERVICE_UNAVAILABLE", "인증서 없음") } }
  assert.equal((await handleAddressLookup(ev(), { ...deps, certs: noCerts })).statusCode, 503)
  assert.equal((await handleAddressLookup(ev(), { ...deps, projectId: undefined })).statusCode, 503)
  assert.equal((await handleAddressLookup(ev(), { ...deps, search: null })).statusCode, 501)
  assert.equal((await handleAddressLookup(ev({ qs: "query=a" }), deps)).statusCode, 400)
  assert.equal(seen.length, 1, "인증 실패·검증 실패 요청은 카카오를 부르지 않음")
})

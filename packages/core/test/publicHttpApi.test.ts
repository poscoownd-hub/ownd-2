// 공개 HTTPS 진입(API Gateway HTTP API v2) 경계: fail closed, 관리 op 거절, 경로 허용 목록(공개/인증/테스트 PG/차단),
// 헤더·크기·base64·메서드 검사, 서버의 테스트 PG 예약 소유자 확인, 원문 자동 삭제 명시 허용. 실제 AWS·Firebase 호출 없음.
import { test, before, after } from "node:test"
import assert from "node:assert/strict"
import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { classifyRoute, createPublicHandler, preparePublicRequest, type HttpApiV2Result } from "../../../server/src/publicHttpApi.ts"
import { loadConfig, PROJECT_ROOT } from "../src/config.ts"
import { LocalFsObjectStorage } from "../src/adapters/dev/localFsObjectStorage.ts"
import { FIREBASE_CERTS_URL, bundleFromGoogleResponse } from "../src/adapters/firebase/idToken.ts"
import { FIREBASE_CERTS_KEY } from "../src/services/firebaseCerts.ts"
import { addDays, toLocalDate } from "../src/domain/time.ts"
import { CERT_A, KID_A, TEST_PROJECT, signToken } from "./firebaseTestToken.ts"

const FB = { OWND_AUTH: "firebase", FIREBASE_PROJECT_ID: TEST_PROJECT }
const bearer = (uid: string) => `Bearer ${signToken({ claims: { sub: uid, user_id: uid, firebase: { sign_in_provider: "google.com" } } })}`
const ev = (method: string, rawPath: string, o: { headers?: Record<string, string>; body?: string; isBase64Encoded?: boolean; query?: string } = {}) => ({
  version: "2.0",
  rawPath,
  rawQueryString: o.query ?? "",
  headers: o.headers ?? {},
  body: o.body,
  isBase64Encoded: o.isBase64Encoded ?? false,
  requestContext: { http: { method } },
})
const status = (p: ReturnType<typeof preparePublicRequest>) => (p.ok ? 0 : p.result.statusCode)

test("공개 진입 fail closed: firebase 인증 모드·프로젝트 ID가 없으면 모든 요청 503, 관리 op 이벤트 404", () => {
  assert.equal(status(preparePublicRequest(ev("GET", "/api/health"), {})), 503)
  assert.equal(status(preparePublicRequest(ev("GET", "/api/health"), { OWND_AUTH: "dev", FIREBASE_PROJECT_ID: "x" })), 503)
  assert.equal(status(preparePublicRequest(ev("GET", "/api/health"), { OWND_AUTH: "firebase" })), 503)
  assert.equal(status(preparePublicRequest({ op: "external-import", batch: {} }, FB)), 404)
  assert.equal(status(preparePublicRequest({ ...ev("GET", "/api/health"), op: "status" }, FB)), 404)
  assert.equal(preparePublicRequest(ev("GET", "/api/health"), FB).ok, true)
})

test("경로 허용 목록: 개발 로그인·개발 시계·제공자 상태·PG 웹훅·객체 원본·알 수 없는 경로 차단, 테스트 PG는 기본 차단", () => {
  for (const [m, p] of [
    ["GET", "/api/dev/accounts"], ["POST", "/api/dev/login/user"], ["POST", "/api/dev/login/operator"], ["POST", "/api/dev/clock"], ["GET", "/api/dev/clock"],
    ["GET", "/api/dev/status"], ["GET", "/api/dev/providers"], ["POST", "/api/pg/webhook"], ["GET", "/api/objects/media/x.png"],
    ["GET", "/api/dev-pg/checkout/pgr_1"], ["POST", "/api/dev-pg/checkout/pgr_1/approve"], ["POST", "/api/dev-pg/checkout/pgr_1/fail"], ["POST", "/api/dev-pg/checkout/pgr_1/resend-webhook"],
    ["GET", "/media/objects/search-raw/c/t.txt"], ["GET", "/media/objects/reviews/f/r.txt"], ["GET", "/api/unknown"], ["DELETE", "/api/community/posts/post_1/comments"], ["DELETE", "/api/facilities/fac_1"], ["POST", "/api/facilities"],
  ] as const) assert.equal(classifyRoute(m, p, {}), "BLOCKED", `${m} ${p}`)
  for (const [m, p] of [["GET", "/api/facilities"], ["GET", "/api/facilities/fac_1/slots"], ["GET", "/api/places"], ["GET", "/api/auth/config"], ["GET", "/media/images/a.jpg"], ["GET", "/media/objects/uploads/review-photos/usr_1/p.png"], ["GET", "/media/objects/uploads/community-photos/usr_1/p.png"]] as const)
    assert.equal(classifyRoute(m, p, {}), "PUBLIC", `${m} ${p}`)
  for (const [m, p] of [["POST", "/api/auth/consumer/session"], ["POST", "/api/bookings"], ["POST", "/api/bookings/bkg_1/payments"], ["GET", "/api/owner/facilities"], ["POST", "/api/events"], ["GET", "/api/facilities/fac_1/reviews"], ["POST", "/api/uploads/review-photo"], ["GET", "/api/community/posts"], ["POST", "/api/community/posts"], ["GET", "/api/community/posts/post_1"], ["PATCH", "/api/community/posts/post_1"], ["POST", "/api/community/posts/post_1/reactions"], ["POST", "/api/uploads/community-photo"], ["GET", "/api/community/posts/post_1/comments"], ["GET", "/api/me/community-posts"], ["GET", "/api/me/chats"], ["POST", "/api/chats"], ["GET", "/api/chats/chat_1/messages"], ["POST", "/api/chats/chat_1/messages"], ["POST", "/api/chats/chat_1/read"], ["DELETE", "/api/community/posts/post_1/comments/pcmt_1"], ["POST", "/api/school-reservations"], ["GET", "/api/me/workout-logs"], ["POST", "/api/me/workout-logs"], ["PATCH", "/api/me/workout-logs/wlog_1"], ["DELETE", "/api/me/workout-logs/wlog_1"]] as const)
    assert.equal(classifyRoute(m, p, {}), "AUTH", `${m} ${p}`)
  assert.equal(classifyRoute("POST", "/api/dev-pg/checkout/pgr_1/approve", { OWND_PUBLIC_TEST_PG: "enabled" }), "TEST_PG")
  assert.equal(classifyRoute("POST", "/api/dev-pg/checkout/pgr_1/resend-webhook", { OWND_PUBLIC_TEST_PG: "enabled" }), "BLOCKED", "웹훅 재전송은 공개하지 않음")
  assert.equal(status(preparePublicRequest(ev("GET", "/api/dev/accounts"), FB)), 404)
})

test("요청 검사: 인증 라우트 Bearer 필수, 개발 헤더·전송 헤더 버림, 공개 조회엔 인증 정보 미전달, 메서드·경로·크기·base64 검사", () => {
  assert.equal(status(preparePublicRequest(ev("GET", "/api/me/bookings", { headers: { "x-ownd-user": "usr_minsu" } }), FB)), 401)
  const ok = preparePublicRequest(ev("GET", "/api/me/bookings", { headers: { Authorization: bearer("u1"), "X-Ownd-User": "usr_minsu", "x-ownd-operator": "opr_t", host: "evil", "x-forwarded-for": "1.2.3.4" } }), FB)
  assert.ok(ok.ok)
  assert.deepEqual(Object.keys(ok.headers).sort(), ["authorization"])
  const pub = preparePublicRequest(ev("GET", "/api/facilities", { headers: { authorization: bearer("u1") }, query: "sport=TENNIS" }), FB)
  assert.ok(pub.ok && !pub.headers.authorization && pub.path === "/api/facilities?sport=TENNIS")
  assert.equal(status(preparePublicRequest(ev("OPTIONS", "/api/health"), FB)), 405)
  for (const p of ["/api/../dev/accounts", "//api/health", "/api/%2e%2e/dev", "/api/health%2F", "/api\\dev"]) assert.equal(status(preparePublicRequest(ev("GET", p), FB)), 400, p)
  assert.equal(status(preparePublicRequest({ ...ev("GET", "/api/health"), version: "1.0" }, FB)), 400)
  const auth = { authorization: bearer("u1"), "content-type": "application/json" }
  assert.equal(status(preparePublicRequest(ev("POST", "/api/events", { headers: auth, body: "x".repeat(1_000_001) }), FB)), 413)
  assert.equal(preparePublicRequest(ev("POST", "/api/uploads/review-photo", { headers: auth, body: "x".repeat(2_000_000) }), FB).ok, true)
  assert.equal(status(preparePublicRequest(ev("POST", "/api/events", { headers: auth, body: "not base64!", isBase64Encoded: true }), FB)), 400)
  const b64 = preparePublicRequest(ev("POST", "/api/events", { headers: auth, body: Buffer.from('{"events":[]}').toString("base64"), isBase64Encoded: true }), FB)
  assert.ok(b64.ok && b64.body.toString() === '{"events":[]}')
  assert.equal(status(preparePublicRequest(ev("GET", "/api/facilities", { body: "x" }), FB)), 400)
  assert.equal(status(preparePublicRequest(ev("POST", "/api/dev-pg/checkout/pgr_1/approve"), { ...FB, OWND_PUBLIC_TEST_PG: "enabled" })), 401)
})

test("원문 자동 삭제: 로컬 저장소는 기본, 배포(S3)는 OWND_RAW_PURGE=enabled일 때만", () => {
  assert.equal(loadConfig({}).rawPurgeEnabled, true)
  assert.equal(loadConfig({ OWND_OBJECT_STORAGE: "s3" }).rawPurgeEnabled, false)
  assert.equal(loadConfig({ OWND_OBJECT_STORAGE: "s3", OWND_RAW_PURGE: "enabled" }).rawPurgeEnabled, true)
  assert.equal(loadConfig({ OWND_OBJECT_STORAGE: "local", OWND_RAW_PURGE: "disabled" }).rawPurgeEnabled, false)
  assert.ok(/if \(config\.rawPurgeEnabled\) \{\s*setInterval/.test(execFileSync("cat", [resolve(PROJECT_ROOT, "server/src/main.ts")]).toString()))
})

// ── 실제 서버(격리, firebase 모드)로 공개 핸들러 경유 ─────────
let server: ChildProcess | null = null
let port = 0
before(async () => {
  port = 8000 + Math.floor(Math.random() * 700) + 150
  const dataDir = mkdtempSync(join(tmpdir(), "ownd-public-"))
  const env = { ...process.env, OWND_DATA_DIR: dataDir, OWND_STORE: "sqlite", OWND_OBJECT_STORAGE: "local", OWND_ENV_FILE: join(dataDir, ".env.none"), PORT: String(port), OWND_BOOKING_FLOW: "payment", ...FB } // 이 파일은 테스트 PG 공개 경로를 검증하므로 결제 방식으로 띄운다
  execFileSync(process.execPath, [resolve(PROJECT_ROOT, "tools/local/seed.ts"), "--reset"], { env, stdio: "ignore" })
  await new LocalFsObjectStorage(join(dataDir, "objects"), () => new Date()).put({ key: FIREBASE_CERTS_KEY, body: JSON.stringify(bundleFromGoogleResponse(JSON.stringify({ [KID_A]: CERT_A }), "max-age=3600", new Date())), contentType: "application/json", retentionDays: null })
  // 로컬 main의 시작 시 갱신도 같은 fixture를 사용한다. 실제 Google 응답이 인증서를 덮어쓰는 경합을 막는다.
  const preload = "data:text/javascript," + encodeURIComponent(`
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = String(input);
      if (url === ${JSON.stringify(FIREBASE_CERTS_URL)}) return Promise.resolve(new Response(${JSON.stringify(JSON.stringify({ [KID_A]: CERT_A }))}, { headers: { "content-type": "application/json", "cache-control": "max-age=3600" } }));
      if (url.startsWith("http://127.0.0.1:")) return original(input, init);
      return Promise.reject(new Error("test external HTTP blocked"));
    };
  `)
  server = spawn(process.execPath, ["--import", preload, resolve(PROJECT_ROOT, "server/src/main.ts")], { env, stdio: "ignore" })
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return
    } catch {
      /* 기동 중 */
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error("서버 기동 실패")
})
after(() => void server?.kill("SIGTERM"))

const parse = (r: HttpApiV2Result) => JSON.parse(Buffer.from(r.body, "base64").toString("utf8") || "null")

test("공개 핸들러 경유(격리 서버): 공개 조회·가입·예약, 다른 사용자의 테스트 PG 승인 403, 소유자 승인 → 확정, 소비자 토큰으로 사장님 API 401", async () => {
  const h = createPublicHandler({ port, ready: async () => {}, env: { ...FB, OWND_PUBLIC_TEST_PG: "enabled" } })
  const call = async (method: string, path: string, o: { uid?: string; body?: unknown; query?: string } = {}) =>
    h(ev(method, path, { query: o.query, headers: { ...(o.uid ? { authorization: bearer(o.uid) } : {}), "content-type": "application/json" }, body: o.body === undefined ? undefined : JSON.stringify(o.body) }))
  const fac = await call("GET", "/api/facilities")
  assert.equal(fac.statusCode, 200)
  assert.equal(fac.isBase64Encoded, true)
  const target = parse(fac).items.find((f: { nextAvailable: unknown }) => f.nextAvailable)
  assert.ok(target, "예약 가능한 시드 시설")
  assert.equal((await call("GET", "/api/dev/accounts")).statusCode, 404)
  assert.equal((await h(ev("GET", "/api/me/bookings", { headers: { "x-ownd-user": "usr_minsu" } }))).statusCode, 401)
  const a = parse(await call("POST", "/api/auth/consumer/session", { uid: "pub-a", body: { displayName: "공개에이" } }))
  await call("POST", "/api/auth/consumer/session", { uid: "pub-b", body: { displayName: "공개비" } })
  const schoolRequest = await call("POST", "/api/school-reservations", { uid: "pub-a", body: { schoolId: "1", facilityNames: ["운동장"], date: addDays(toLocalDate(new Date(), "Asia/Seoul"), 1), startTime: "18:00", endTime: "20:00", purpose: "공개 API 검증", userName: "공개에이", userPhone: "010-1234-5678", message: "테스트" } })
  assert.equal(schoolRequest.statusCode, 200, JSON.stringify(parse(schoolRequest)))
  assert.equal(parse(schoolRequest).status, "PENDING")
  const liveSchoolRequest = await call("POST", "/api/school-reservations", { uid: "pub-a", body: { schoolId: "kakao-5678", schoolName: "새봄초등학교", schoolAddress: "서울특별시 강서구 예시로 12", facilityNames: ["기타"], date: addDays(toLocalDate(new Date(), "Asia/Seoul"), 2), startTime: "18:00", endTime: "20:00", purpose: "카카오 검색 학교 API 검증", userName: "공개에이", userPhone: "010-1234-5678" } })
  assert.equal(liveSchoolRequest.statusCode, 200, JSON.stringify(parse(liveSchoolRequest)))
  assert.equal(parse(liveSchoolRequest).schoolId, "kakao-5678")
  assert.equal(parse(liveSchoolRequest).schoolName, "새봄초등학교")
  assert.equal(parse(liveSchoolRequest).schoolAddress, "서울특별시 강서구 예시로 12")
  assert.equal(parse(liveSchoolRequest).status, "PENDING")
  const workoutInput = { date: toLocalDate(new Date(), "Asia/Seoul"), weightTraining: ["스쿼트"], cardio: { type: "러닝", durationMinutes: 25 }, targetArea: "하체", review: "API 검증" }
  const workoutSaved = await call("POST", "/api/me/workout-logs", { uid: "pub-a", body: workoutInput })
  assert.equal(workoutSaved.statusCode, 200, JSON.stringify(parse(workoutSaved)))
  assert.equal(parse(workoutSaved).userId, a.user.userId)
  const workoutId = parse(workoutSaved).logId as string
  const ownLogs = parse(await call("GET", "/api/me/workout-logs", { uid: "pub-a" }))
  const otherLogs = parse(await call("GET", "/api/me/workout-logs", { uid: "pub-b" }))
  assert.equal(ownLogs.items.length, 1)
  assert.equal(ownLogs.items[0].logId, workoutId)
  assert.equal(otherLogs.items.length, 0)
  const workoutUpdated = await call("PATCH", `/api/me/workout-logs/${workoutId}`, { uid: "pub-a", body: { ...workoutInput, weightTraining: ["레그 프레스"], cardio: { type: "", durationMinutes: null }, review: "수정 완료" } })
  assert.equal(workoutUpdated.statusCode, 200, JSON.stringify(parse(workoutUpdated)))
  assert.equal(parse(workoutUpdated).review, "수정 완료")
  assert.equal((await call("DELETE", `/api/me/workout-logs/${workoutId}`, { uid: "pub-b" })).statusCode, 404)
  assert.equal((await call("DELETE", `/api/me/workout-logs/${workoutId}`, { uid: "pub-a" })).statusCode, 200)
  const slot = target.nextAvailable as { slotId: string; price: { amount: number; currency: string } }
  const booking = await call("POST", "/api/bookings", { uid: "pub-a", body: { slotId: slot.slotId, partySize: 1, expectedPrice: slot.price, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: crypto.randomUUID() } })
  assert.equal(booking.statusCode, 200, JSON.stringify(parse(booking)))
  const bookingId = parse(booking).booking.bookingId
  const pay = parse(await call("POST", `/api/bookings/${bookingId}/payments`, { uid: "pub-a", body: { method: "카드", idempotencyKey: crypto.randomUUID() } }))
  const ref = pay.payment.pgReference as string
  assert.equal((await call("POST", `/api/dev-pg/checkout/${ref}/approve`, { body: {} })).statusCode, 401, "토큰 없음")
  assert.equal((await call("POST", `/api/dev-pg/checkout/${ref}/approve`, { uid: "pub-b", body: {} })).statusCode, 403, "다른 사용자")
  assert.equal((await call("GET", `/api/dev-pg/checkout/${ref}`, { uid: "pub-b" })).statusCode, 403)
  assert.equal((await call("POST", `/api/dev-pg/checkout/${ref}/approve`, { uid: "pub-a", body: {} })).statusCode, 200)
  let confirmed = ""
  for (let i = 0; i < 20 && confirmed !== "CONFIRMED"; i++) {
    confirmed = parse(await call("GET", `/api/bookings/${bookingId}`, { uid: "pub-a" })).booking.status
    if (confirmed !== "CONFIRMED") await new Promise((r) => setTimeout(r, 100))
  }
  assert.equal(confirmed, "CONFIRMED")
  assert.equal((await call("GET", `/api/bookings/${bookingId}`, { uid: "pub-b" })).statusCode, 403, "남의 예약 조회")
  assert.equal((await call("GET", "/api/owner/facilities", { uid: "pub-a" })).statusCode, 401, "소비자 연결만 있는 uid")
  assert.ok(a.user.userId.startsWith("usr_"))
  // 테스트 PG 공개 허용이 꺼진 기본 설정에서는 소유자라도 404
  const strict = createPublicHandler({ port, ready: async () => {}, env: FB })
  assert.equal((await strict(ev("POST", `/api/dev-pg/checkout/${ref}/approve`, { headers: { authorization: bearer("pub-a") } }))).statusCode, 404)
  // 루프백 서버 자체도 firebase 모드에서는 개발 시계 이동 거부
  const clock = await fetch(`http://127.0.0.1:${port}/api/dev/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offsetMinutes: 60 }) })
  assert.equal(clock.status, 403)
})

// ── main.ts 라우트 표 전수 대조 ───────────────────────────
import { readFileSync } from "node:fs"
import { resolveMediaUrl } from "../src/client/index.ts"
import { S3ObjectStorage } from "../src/adapters/s3/s3ObjectStorage.ts"
import { REVIEW_PHOTO_PREFIX } from "../src/services/social.ts"

/** 공개 진입에서 일부러 막는 라우트(개발·운영자 내부·실제 계약 없는 PG). 이 목록 밖의 main.ts 라우트가 BLOCKED면 실패 */
const INTENTIONALLY_BLOCKED = new Set([
  "GET /api/dev/accounts", "POST /api/dev/login/user", "POST /api/dev/login/operator", "GET /api/dev/clock", "POST /api/dev/clock",
  "GET /api/dev/status", "GET /api/dev/providers",
  "GET /api/dev-pg/checkout/:ref", "POST /api/dev-pg/checkout/:ref/approve", "POST /api/dev-pg/checkout/:ref/fail", "POST /api/dev-pg/checkout/:ref/resend-webhook",
  "POST /api/pg/webhook", "GET /api/objects/media/:rest",
])
/** 공개 진입에서 테스트 PG를 명시 허용했을 때 열리는 라우트(Bearer + 서버 소유자 확인) */
const TEST_PG_ROUTES = new Set(["GET /api/dev-pg/checkout/:ref", "POST /api/dev-pg/checkout/:ref/approve", "POST /api/dev-pg/checkout/:ref/fail"])

test("main.ts 라우트 전수: 차단 목록 외 모든 라우트가 공개 진입으로 전달되고, 공개(무인증) 분류는 서버도 인증을 요구하지 않는 라우트뿐", () => {
  const src = readFileSync(resolve(PROJECT_ROOT, "server/src/main.ts"), "utf8")
  // route("METHOD", "/path", …) 줄마다 다음 route( 줄 전까지를 그 라우트 본문으로 본다
  const starts = [...src.matchAll(/^route\("([A-Z]+)", "([^"]+)"/gm)]
  const end = src.indexOf("// ── HTTP 처리")
  const routes = starts.map((m, i) => ({ method: m[1]!, path: m[2]!, body: src.slice(m.index!, i + 1 < starts.length ? starts[i + 1]!.index! : end) }))
  assert.equal(routes.length, (src.match(/^route\("/gm) ?? []).length, "모든 route() 줄을 읽음")
  assert.ok(routes.length >= 80)
  const sample = (p: string) => p.replace(/:[a-zA-Z]+/g, "x_1")
  const problems: string[] = []
  for (const r of routes) {
    const key = `${r.method} ${r.path}`
    const access = classifyRoute(r.method, sample(r.path), {})
    const withTestPg = classifyRoute(r.method, sample(r.path), { OWND_PUBLIC_TEST_PG: "enabled" })
    if (INTENTIONALLY_BLOCKED.has(key)) {
      if (access !== "BLOCKED") problems.push(`${key}: 차단이어야 함(${access})`)
      if (TEST_PG_ROUTES.has(key) !== (withTestPg === "TEST_PG")) problems.push(`${key}: 테스트 PG 허용 분류 불일치(${withTestPg})`)
      continue
    }
    if (access === "BLOCKED") problems.push(`${key}: 앱 라우트가 공개 진입에서 빠짐`)
    const needsAuth = /r\.(userId|operatorId|asUser|asOperator)\(\)|r\.headers\.authorization/.test(r.body) // 세션 라우트는 Bearer를 직접 검증
    if (access === "PUBLIC" && needsAuth) problems.push(`${key}: 서버는 인증을 요구하는데 공개로 분류`)
    if (access === "AUTH" && !needsAuth) problems.push(`${key}: 서버는 무인증인데 Bearer 필수로 분류(공개 조회로 옮길지 검토)`)
  }
  assert.deepEqual(problems, [])
  // 공용 클라이언트가 부르는 경로가 전부 main.ts에 있는지(앱 호출자 누락 방지)
  const client = readFileSync(resolve(PROJECT_ROOT, "packages/core/src/client/index.ts"), "utf8")
  const called = [...client.matchAll(/call<[^>]*>\("([A-Z]+)", [`"]((?:[^`"$?]|\$\{(?!qs)[^}]+\})+)/g)].map((m) => `${m[1]} /api${m[2]!.replace(/\$\{[^}]+\}/g, "x")}`)
  assert.ok(called.length > 60)
  const clientBlocked = called.filter((c) => {
    const [m, path] = c.split(" ") as [string, string]
    return !/^\/api\/(dev|dev-pg)\//.test(path) && classifyRoute(m, path, {}) === "BLOCKED"
  })
  assert.deepEqual(clientBlocked, [], "앱 호출 경로(개발용 제외)는 공개 진입에서 막히지 않아야 함")
})

test("미디어: 실제 저장 키(uploads/review-photos/<사용자>/<파일>)·시설 이미지가 HTTPS 절대 URL로 해석되고 공개 진입 허용 경로와 일치, 다른 객체는 차단", () => {
  const s3 = new S3ObjectStorage("bucket-for-test", { client: {} as never })
  const key = `${REVIEW_PHOTO_PREFIX}usr_9102238d256a45e98f04/874b1170-a1d2-4c16-a493-f8cf6a56413e.png`
  const rel = s3.publicUrl(key)
  assert.equal(rel, `/media/objects/${key}`)
  const base = "https://abc123.execute-api.ap-northeast-2.amazonaws.com/api"
  const abs = resolveMediaUrl(base, rel)!
  assert.equal(abs, `https://abc123.execute-api.ap-northeast-2.amazonaws.com${rel}`)
  const u = new URL(abs)
  assert.equal(classifyRoute("GET", u.pathname, {}), "PUBLIC")
  assert.ok(preparePublicRequest({ version: "2.0", rawPath: u.pathname, rawQueryString: "", headers: {}, requestContext: { http: { method: "GET" } } }, FB).ok)
  assert.equal(classifyRoute("GET", "/media/images/seongsu-tennis.jpg", {}), "PUBLIC")
  assert.equal(resolveMediaUrl(base, "/media/images/a.jpg"), "https://abc123.execute-api.ap-northeast-2.amazonaws.com/media/images/a.jpg")
  for (const p of ["/media/objects/search-raw/cnv_1/trn_1.txt", "/media/objects/reviews/fac_1/rvw_1.txt", "/media/objects/auth/firebase-certs.json", "/media/objects/uploads/other/x/y.png"])
    assert.equal(classifyRoute("GET", p, {}), "BLOCKED", p)
})

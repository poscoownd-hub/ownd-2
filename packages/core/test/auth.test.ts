// v5 실제 인증: ID 토큰 검증(공식 클레임 규칙), 인증서 TTL(max-age−Age, validTo 상한), fail closed, 키 회전 재조회,
// uid ↔ 주체 안정 연결, 사업자 권한 경계(시드 자동 연결 금지), 갱신 함수, RDS TLS 연결 설정, 관리 오류 로그.
import { test } from "node:test"
import assert from "node:assert/strict"
import { X509Certificate } from "node:crypto"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { OwndError } from "../src/contract/errors.ts"
import { bundleFromGoogleResponse, verifyFirebaseIdToken, FIREBASE_CERTS_URL, CERT_BUNDLE_MAX_TTL_MS } from "../src/adapters/firebase/idToken.ts"
import { FirebaseCertStore, FIREBASE_CERTS_KEY, UNKNOWN_KID_RELOAD_INTERVAL_MS } from "../src/services/firebaseCerts.ts"
import * as auth from "../src/services/auth.ts"
import * as facilities from "../src/services/facilities.ts"
import { LocalFsObjectStorage } from "../src/adapters/dev/localFsObjectStorage.ts"
import { postgresConnectionConfig } from "../src/adapters/postgres/connection.ts"
import { refreshFirebaseCerts } from "../../../server/src/firebaseCertRefresher.ts"
import { runAdminOp } from "../../../server/src/adminOps.ts"
import { makeEnv } from "./helpers.ts"

import { CERT_A, CERT_B, KEY_B, KID_A, KID_B, TEST_PROJECT as PROJECT, signToken } from "./firebaseTestToken.ts"
const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code

test("ID 토큰 검증: 공식 규칙(RS256·kid·서명·exp·iat·auth_time·aud·iss·sub) 위반은 모두 거절", () => {
  const now = new Date()
  const certs = { [KID_A]: CERT_A }
  const ok = verifyFirebaseIdToken(signToken({ now }), { projectId: PROJECT, certs, now })
  assert.equal(ok.uid, "uid-1")
  assert.equal(ok.signInProvider, "password")
  const t = Math.floor(now.getTime() / 1000)
  const bad: Array<[string, string]> = [
    ["alg", signToken({ alg: "HS256", now })],
    ["kid", signToken({ kid: "unknownkid123", now })],
    ["서명", signToken({ key: KEY_B, now })], // kid A인데 다른 키로 서명
    ["exp", signToken({ now, claims: { exp: t - 3600 } })],
    ["iat", signToken({ now, claims: { iat: t + 3600 } })],
    ["auth_time", signToken({ now, claims: { auth_time: t + 3600 } })],
    ["aud", signToken({ now, claims: { aud: "other-project" } })],
    ["iss", signToken({ now, claims: { iss: "https://securetoken.google.com/other-project" } })],
    ["sub", signToken({ now, claims: { sub: "" } })],
  ]
  for (const [reason, token] of bad) assert.throws(() => verifyFirebaseIdToken(token, { projectId: PROJECT, certs, now }), (e: Error & { reason?: string }) => e.reason === reason, reason)
  const [h, p] = signToken({ now }).split(".")
  assert.throws(() => verifyFirebaseIdToken(`${h}.${p}.`, { projectId: PROJECT, certs, now }))
  assert.throws(() => verifyFirebaseIdToken("not.a.jwt!", { projectId: PROJECT, certs, now }))
})

test("인증서 TTL: max-age−Age로 원본 만료를 연장하지 않고, 인증서 validTo·24시간을 넘지 않으며, 형식·캐시 금지 응답은 거절", () => {
  const now = new Date()
  const body = JSON.stringify({ [KID_A]: CERT_A })
  const plain = bundleFromGoogleResponse(body, "public, max-age=3600, must-revalidate, no-transform", now)
  assert.equal(Date.parse(plain.expiresAt) - now.getTime(), 3600_000)
  const aged = bundleFromGoogleResponse(body, "public, max-age=3600", now, "3000")
  assert.equal(Date.parse(aged.expiresAt) - now.getTime(), 600_000, "중간 캐시가 보관한 Age만큼 줄인다")
  assert.throws(() => bundleFromGoogleResponse(body, "public, max-age=3600", now, "3590"), /짧음/)
  assert.throws(() => bundleFromGoogleResponse(body, "public, max-age=3600", now, "abc"), /Age/)
  assert.equal(Date.parse(bundleFromGoogleResponse(body, "max-age=999999", now).expiresAt) - now.getTime(), CERT_BUNDLE_MAX_TTL_MS)
  const validTo = Date.parse(new X509Certificate(CERT_A).validTo)
  const nearEnd = new Date(validTo - 2 * 3600_000)
  assert.equal(Date.parse(bundleFromGoogleResponse(body, "max-age=21600", nearEnd).expiresAt), validTo, "묶음 만료 ≤ 인증서 validTo")
  assert.throws(() => bundleFromGoogleResponse(body, "max-age=3600", new Date(validTo - 30_000)), /만료/)
  assert.throws(() => bundleFromGoogleResponse(body, null, now), /max-age/)
  assert.throws(() => bundleFromGoogleResponse(body, "no-store, max-age=3600", now), /캐시 금지/)
  assert.throws(() => bundleFromGoogleResponse(JSON.stringify({ [KID_A]: "not a cert" }), "max-age=3600", now))
  assert.throws(() => bundleFromGoogleResponse(JSON.stringify({ "bad kid!": CERT_A }), "max-age=3600", now))
  assert.throws(() => bundleFromGoogleResponse("[]", "max-age=3600", now))
})

function memStore(start = new Date()) {
  let now = start.getTime()
  const storage = new LocalFsObjectStorage(mkdtempSync(join(tmpdir(), "ownd-certs-")), () => new Date(now))
  let gets = 0
  const counted = new Proxy(storage, { get: (t, k) => (k === "get" ? (key: string) => (gets++, t.get(key)) : Reflect.get(t, k)) })
  const put = async (certs: Record<string, string>, at: Date, maxAge = 3600) =>
    storage.put({ key: FIREBASE_CERTS_KEY, body: JSON.stringify(bundleFromGoogleResponse(JSON.stringify(certs), `max-age=${maxAge}`, at)), contentType: "application/json", retentionDays: null })
  return { storage: counted, put, gets: () => gets, advance: (ms: number) => (now += ms), clock: () => new Date(now) }
}

test("인증서 저장소: 없음·만료·형식 오류는 503(fail closed), 새 kid는 저장소 최신 사본을 간격 제한 아래 1회 재조회, 없는 kid·TTL 지난 키는 불허", async () => {
  const m = memStore()
  const store = new FirebaseCertStore(m.storage, { clock: m.clock })
  await assert.rejects(store.certs(KID_A), isCode("SERVICE_UNAVAILABLE"))
  await m.storage.put({ key: FIREBASE_CERTS_KEY, body: "{bad", contentType: "application/json", retentionDays: null })
  await assert.rejects(store.certs(KID_A), isCode("SERVICE_UNAVAILABLE"))
  await m.put({ [KID_A]: CERT_A }, m.clock())
  assert.ok((await store.certs(KID_A))[KID_A])
  const g0 = m.gets()
  await store.certs(KID_A)
  assert.equal(m.gets(), g0, "유효한 메모리 사본은 다시 읽지 않음")
  // 키 회전: 갱신 함수가 새 kid를 포함한 사본을 썼다
  m.advance(1000)
  await m.put({ [KID_A]: CERT_A, [KID_B]: CERT_B }, m.clock())
  const rotated = await store.certs(KID_B)
  assert.ok(rotated[KID_B], "새 kid → 저장소 최신 사본 재조회")
  // 가짜 kid 반복: 간격 안에서는 S3를 다시 읽지 않고, 여전히 그 kid는 없다(직전 회전 재조회도 간격에 포함)
  const g0b = m.gets()
  await store.certs("fakekid00000000")
  assert.equal(m.gets(), g0b, "직전 재조회 후 간격 안 → 재조회 없음")
  m.advance(UNKNOWN_KID_RELOAD_INTERVAL_MS + 1)
  const g1 = m.gets()
  assert.equal((await store.certs("fakekid00000001"))["fakekid00000001"], undefined)
  assert.equal((await store.certs("fakekid00000002"))["fakekid00000002"], undefined)
  assert.equal(m.gets(), g1 + 1, "간격 제한: 1회만 재조회")
  m.advance(UNKNOWN_KID_RELOAD_INTERVAL_MS + 1)
  await store.certs("fakekid00000003")
  assert.equal(m.gets(), g1 + 2)
  // TTL 경과 + 갱신 없음 → 거부
  m.advance(3600_000)
  await assert.rejects(store.certs(KID_A), isCode("SERVICE_UNAVAILABLE"))
})

test("인증서 저장소: 키 회전 재조회가 더 오래된 사본으로 되돌리지 않음", async () => {
  const m = memStore()
  const store = new FirebaseCertStore(m.storage, { clock: m.clock })
  const older = new Date(m.clock().getTime() - 60_000)
  await m.put({ [KID_A]: CERT_A }, m.clock())
  await store.certs(KID_A)
  await m.put({ [KID_B]: CERT_B }, older) // 늦게 도착한 옛 사본
  const c = await store.certs(KID_B)
  assert.equal(c[KID_B], undefined)
  assert.ok(c[KID_A])
})

async function authEnv() {
  const env = await makeEnv()
  const certStore = new FirebaseCertStore(env.ctx.storage, { clock: () => env.ctx.clock.now() })
  await env.ctx.storage.put({ key: FIREBASE_CERTS_KEY, body: JSON.stringify(bundleFromGoogleResponse(JSON.stringify({ [KID_A]: CERT_A }), "max-age=3600", env.ctx.clock.now())), contentType: "application/json", retentionDays: null })
  const v: auth.AuthVerifier = { projectId: PROJECT, certStore }
  const bearer = (uid: string, extra: Record<string, unknown> = {}) => `Bearer ${signToken({ now: env.ctx.clock.now(), claims: { sub: uid, user_id: uid, ...extra } })}`
  const googleBearer = (uid: string, extra: Record<string, unknown> = {}) => bearer(uid, { ...extra, firebase: { sign_in_provider: "google.com" } })
  return { env, v, bearer, googleBearer }
}

test("소비자 Firebase 인증은 Google provider만 허용하고 사업자 인증은 유지", async () => {
  const { env, v, bearer } = await authEnv()
  const passwordToken = bearer("uid-google-only")
  await assert.rejects(
    auth.consumerSession(env.ctx, v, passwordToken, { displayName: "이메일 사용자" }),
    (e) => isCode("UNAUTHENTICATED")(e) && (e as OwndError).details?.reason === "unsupported_sign_in_provider",
  )
  assert.equal(await env.repo.read((s) => s.count("authIdentities", { subject: "uid-google-only" })), 0, "거부된 토큰으로 사용자 연결을 만들지 않음")

  const googleToken = bearer("uid-google-only", { firebase: { sign_in_provider: "google.com" } })
  const consumer = await auth.consumerSession(env.ctx, v, googleToken, { displayName: "구글 사용자" })
  assert.equal(await auth.resolvePrincipal(env.ctx, v, googleToken, "USER"), consumer.user.userId)
  await assert.rejects(
    auth.resolvePrincipal(env.ctx, v, passwordToken, "USER"),
    (e) => isCode("UNAUTHENTICATED")(e) && (e as OwndError).details?.reason === "unsupported_sign_in_provider",
  )

  const operator = await auth.ownerSession(env.ctx, v, bearer("uid-owner-password"), { displayName: "사장님" })
  assert.match(operator.operator.operatorId, /^opr_/)
})

test("uid 연결: 가입은 이름과 함께 명시적으로만, 같은 uid는 같은 사용자, 앱별 주체 분리, 시드 사용자에 자동 연결하지 않음", async () => {
  const { env, v, bearer, googleBearer } = await authEnv()
  await assert.rejects(auth.consumerSession(env.ctx, v, googleBearer("uid-new"), {}), (e) => isCode("VALIDATION_FAILED")(e) && (e as OwndError).details?.needsProfile === true)
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, googleBearer("uid-new"), "USER"), (e) => isCode("UNAUTHENTICATED")(e) && (e as OwndError).details?.needsSignup === true)
  const first = await auth.consumerSession(env.ctx, v, googleBearer("uid-new"), { displayName: "새 사용자" })
  assert.match(first.user.userId, /^usr_/)
  assert.notEqual(first.user.userId, "usr_a")
  const again = await auth.consumerSession(env.ctx, v, googleBearer("uid-new"), { displayName: "다른 이름" })
  assert.equal(again.user.userId, first.user.userId, "같은 uid → 같은 사용자(이름으로 새 계정 안 만듦)")
  assert.equal(again.user.displayName, "새 사용자")
  assert.notEqual(again.session.sessionId, first.session.sessionId)
  assert.equal(await auth.resolvePrincipal(env.ctx, v, googleBearer("uid-new"), "USER"), first.user.userId)
  // 소비자 연결만 있는 uid는 사장님 API를 쓸 수 없다
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, bearer("uid-new"), "OPERATOR"), isCode("UNAUTHENTICATED"))
  // 시드 id를 sub로 넣어도 시드 계정이 되지 않는다
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, googleBearer("usr_a"), "USER"), isCode("UNAUTHENTICATED"))
  // 토큰 문제는 401, 인증서 만료는 503
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, googleBearer("uid-new", { aud: "x" }), "USER"), isCode("UNAUTHENTICATED"))
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, undefined, "USER"), isCode("UNAUTHENTICATED"))
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, "Basic abc", "USER"), isCode("UNAUTHENTICATED"))
  assert.equal(await env.repo.read((s) => s.count("authIdentities", { subject: "uid-new" })), 1)
  env.ctx.clock.offsetMs = 2 * 3600_000
  await assert.rejects(auth.resolvePrincipal(env.ctx, v, googleBearer("uid-new"), "USER"), isCode("SERVICE_UNAVAILABLE"))
})

test("사업자 권한 경계: 새 사업자는 시설 0개, 시드 시설 접근 불가, 직접 등록한 시설만 관리", async () => {
  const { env, v, bearer } = await authEnv()
  const r = await auth.ownerSession(env.ctx, v, bearer("uid-owner"), { displayName: "새 사장님" })
  assert.deepEqual(r.facilityIds, [])
  const opId = await auth.resolvePrincipal(env.ctx, v, bearer("uid-owner"), "OPERATOR")
  assert.equal(opId, r.operator.operatorId)
  assert.notEqual(opId, "opr_t")
  assert.equal(await env.repo.read((s) => s.count("memberships", { operatorId: opId })), 0)
  await assert.rejects(facilities.ownerSpaces(env.ctx, opId, env.facilityId), isCode("FORBIDDEN"))
  await assert.rejects(facilities.updateFacility(env.ctx, opId, env.facilityId, { description: "탈취" }), isCode("FORBIDDEN"))
  assert.deepEqual(await facilities.ownerFacilities(env.ctx, opId), [])
  const all = { open: "09:00", close: "22:00" }
  const mine = await facilities.createFacility(env.ctx, opId, { name: "내 풋살장", ownership: "PRIVATE", address: "서울 마포구", regionCode: "SEOUL_MAPO", regionLabel: "마포구", location: { lat: 37.56, lng: 126.9 }, sports: ["FUTSAL"], description: "", parkingInfo: "", amenities: [], imageKeys: [], externalBookingUrl: null, operatingHours: { "0": all, "1": all, "2": all, "3": all, "4": all, "5": all, "6": all } })
  assert.deepEqual((await facilities.ownerFacilities(env.ctx, opId)).map((f) => f.facilityId), [mine.facilityId])
  assert.deepEqual((await auth.ownerSession(env.ctx, v, bearer("uid-owner"), {})).facilityIds, [mine.facilityId])
  // 기존 시드 사장님은 새 시설을 볼 수 없다
  await assert.rejects(facilities.ownerSpaces(env.ctx, "opr_t", mine.facilityId), isCode("FORBIDDEN"))
})

test("인증서 갱신 함수: 공식 URL만 GET(리다이렉트 거부), max-age·Age 반영해 저장, 잘못된 응답은 저장하지 않음", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ownd-refresh-"))
  const now = new Date()
  const storage = new LocalFsObjectStorage(dir, () => now)
  const calls: Array<{ url: string; init: RequestInit | undefined }> = []
  const fake = (status: number, headers: Record<string, string>, body: string) =>
    (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return new Response(body, { status, headers })
    }) as typeof fetch
  const out = await refreshFirebaseCerts({ storage, now: () => now, fetchImpl: fake(200, { "content-type": "application/json; charset=UTF-8", "cache-control": "public, max-age=20000", age: "500" }, JSON.stringify({ [KID_A]: CERT_A, [KID_B]: CERT_B })) })
  assert.equal(out.kids, 2)
  assert.equal(Date.parse(out.expiresAt) - now.getTime(), 19_500_000)
  assert.equal(calls[0]!.url, FIREBASE_CERTS_URL)
  assert.equal(calls[0]!.init?.redirect, "error")
  const saved = (await storage.get(FIREBASE_CERTS_KEY))!
  const before = Buffer.from(saved.body).toString("utf8")
  await assert.rejects(refreshFirebaseCerts({ storage, now: () => now, fetchImpl: fake(200, { "content-type": "application/json" }, JSON.stringify({ [KID_A]: CERT_A })) }), /max-age/)
  await assert.rejects(refreshFirebaseCerts({ storage, now: () => now, fetchImpl: fake(500, { "content-type": "application/json", "cache-control": "max-age=3600" }, "{}") }), /500/)
  await assert.rejects(refreshFirebaseCerts({ storage, now: () => now, fetchImpl: fake(200, { "content-type": "text/html", "cache-control": "max-age=3600" }, "<html>") }), /content-type/)
  assert.equal(Buffer.from((await storage.get(FIREBASE_CERTS_KEY))!.body).toString("utf8"), before, "실패한 갱신은 기존 사본을 덮어쓰지 않음")
})

test("RDS 연결 설정: PG* 환경변수 + 번들 rds-ca.pem으로 인증서·호스트 검증, 검증 비활성화 거부", () => {
  const root = mkdtempSync(join(tmpdir(), "ownd-pgca-"))
  const base = { PGHOST: "db.example.internal", PGDATABASE: "ownd", PGUSER: "u", PGPASSWORD: "p" }
  assert.throws(() => postgresConnectionConfig({}, { projectRoot: root }), /PGHOST/)
  const noCa = postgresConnectionConfig({ ...base, PGSSLMODE: "verify-full" }, { projectRoot: root })
  assert.equal(noCa.ssl, undefined, "CA 파일이 없으면 기존 동작(pg가 PGSSLMODE 해석)")
  assert.equal(noCa.connectionString, undefined, "DATABASE_URL 없이 PG* 환경변수 사용")
  writeFileSync(join(root, "rds-ca.pem"), CERT_A)
  for (const mode of ["verify-full", "verify-ca", "require", undefined]) {
    const c = postgresConnectionConfig({ ...base, PGSSLMODE: mode }, { projectRoot: root })
    assert.deepEqual(c.ssl, { ca: CERT_A, rejectUnauthorized: true }, String(mode))
  }
  assert.throws(() => postgresConnectionConfig({ ...base, PGSSLMODE: "no-verify" }, { projectRoot: root }), /no-verify/)
  assert.throws(() => postgresConnectionConfig({ DATABASE_URL: "postgres://h/db?sslmode=no-verify" }, { projectRoot: root }), /no-verify/)
  assert.throws(() => postgresConnectionConfig({ ...base, PGSSLROOTCERT: join(root, "missing.pem") }, { projectRoot: root }), /PGSSLROOTCERT/)
  assert.equal(postgresConnectionConfig({ ...base, PGSSLMODE: "disable" }, { projectRoot: root }).ssl, undefined)
})

test("관리 작업 내부 오류: 응답·로그에 원 오류 메시지(접속 정보 등)를 남기지 않음", async () => {
  const env = await makeEnv()
  const secret = "postgres://admin:SuperSecret123@db.internal:5432/ownd"
  const ctx = { ...env.ctx, repo: { ...env.ctx.repo, kind: "sqlite" as const, syncVersion: async () => { throw Object.assign(new Error(`connect failed ${secret}`), { code: "28P01" }) } } }
  const logs: string[] = []
  const orig = console.error
  console.error = (...a: unknown[]) => void logs.push(a.map(String).join(" "))
  try {
    const r = await runAdminOp({ op: "status" }, { ctx: ctx as never, env: { OWND_ADMIN_OPS: "status" } })
    assert.equal(r.ok, false)
    assert.ok(!JSON.stringify(r).includes("SuperSecret"))
    assert.ok(!r.ok && r.error.message.includes("28P01"))
  } finally {
    console.error = orig
  }
  assert.equal(logs.length, 1)
  assert.ok(!logs[0]!.includes("SuperSecret") && !logs[0]!.includes("db.internal"))
  assert.deepEqual(JSON.parse(logs[0]!), { event: "admin_op_failed", op: "status", errorName: "Error", pgCode: "28P01" })
})

// 격리 E2E: OWND_AUTH=firebase 서버(임시 DB·임시 객체 저장소·임시 포트)를 두 앱과 같은 공용 클라이언트로 호출한다.
// 실제 Firebase·AWS·외부 API를 부르지 않는다 — 토큰은 테스트 전용 자체 서명 키(packages/core/test/fixtures)로 만든다.
// 확인: 인증서 없음 fail closed → 인증서 저장 후 로그인, 개발 로그인·헤더 거부, 가입·재로그인 uid 고정, 소비자 검색→노출·클릭 이벤트(분석 호출자),
//       새 사장님 시설 0개·시드 시설 거부·직접 등록, 대시보드 노출·우선순위 수요, 지역 구간, 변경 전후.
// 실행: node tools/local/verifyAuthAnalyticsE2E.ts [보고서 경로(선택)]
import { spawn, execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { createApiClient, ApiClientError } from "../../packages/core/src/client/index.ts"
import { LocalFsObjectStorage } from "../../packages/core/src/adapters/dev/localFsObjectStorage.ts"
import { bundleFromGoogleResponse } from "../../packages/core/src/adapters/firebase/idToken.ts"
import { FIREBASE_CERTS_KEY } from "../../packages/core/src/services/firebaseCerts.ts"
import { PROJECT_ROOT } from "../../packages/core/src/config.ts"
import { CERT_A, KID_A, TEST_PROJECT, signToken } from "../../packages/core/test/firebaseTestToken.ts"

const port = 8000 + Math.floor(Math.random() * 800) + 100
const dataDir = mkdtempSync(join(tmpdir(), "ownd-auth-e2e-"))
const env = { ...process.env, OWND_DATA_DIR: dataDir, OWND_STORE: "sqlite", OWND_OBJECT_STORAGE: "local", OWND_ENV_FILE: join(dataDir, ".env.none"), PORT: String(port), OWND_AUTH: "firebase", FIREBASE_PROJECT_ID: TEST_PROJECT }
const base = `http://127.0.0.1:${port}/api`
const results: Array<{ name: string; ok: boolean; detail: string }> = []
async function step(name: string, fn: () => Promise<string>) {
  try {
    results.push({ name, ok: true, detail: await fn() })
  } catch (e) {
    results.push({ name, ok: false, detail: e instanceof Error ? e.message : String(e) })
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg)
}
async function expectError(p: Promise<unknown>, status: number, code?: string): Promise<ApiClientError> {
  try {
    await p
  } catch (e) {
    if (e instanceof ApiClientError && e.status === status && (!code || e.error.code === code)) return e
    throw new Error(`예상 ${status}${code ? `/${code}` : ""}, 실제 ${e instanceof ApiClientError ? `${e.status}/${e.error.code}` : String(e)}`)
  }
  throw new Error(`예상 ${status} 오류인데 성공함`)
}
const tokenFor = (uid: string) => signToken({ claims: { sub: uid, user_id: uid } })
const clientFor = (getAuth: () => { idToken?: string; userId?: string; operatorId?: string }) => createApiClient({ baseUrl: base, getAuth })

execFileSync(process.execPath, [resolve(PROJECT_ROOT, "tools/local/seed.ts"), "--reset"], { env, stdio: "ignore" })
const server = spawn(process.execPath, [resolve(PROJECT_ROOT, "server/src/main.ts")], { env, stdio: ["ignore", "ignore", "pipe"] })
let serverErr = ""
server.stderr.on("data", (d) => (serverErr += String(d)))
try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) break
    } catch {
      /* 아직 기동 중 */
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  const consumer = clientFor(() => ({ idToken: tokenFor("e2e-consumer-uid") }))
  const owner = clientFor(() => ({ idToken: tokenFor("e2e-owner-uid") }))

  await step("인증 설정 공개 조회: firebase 모드·개발 로그인 꺼짐", async () => {
    const c = await clientFor(() => ({})).authConfig()
    assert(c.mode === "firebase" && !c.devLogin && c.firebaseProjectId === TEST_PROJECT, JSON.stringify(c))
    return JSON.stringify(c)
  })
  await step("인증서 사본 없음 → 로그인 확인 거부(503 fail closed)", async () => {
    const e = await expectError(consumer.consumerSession({ displayName: "이투이" }), 503, "SERVICE_UNAVAILABLE")
    return e.error.message
  })
  await new LocalFsObjectStorage(join(dataDir, "objects"), () => new Date()).put({
    key: FIREBASE_CERTS_KEY,
    body: JSON.stringify(bundleFromGoogleResponse(JSON.stringify({ [KID_A]: CERT_A }), "public, max-age=3600", new Date())),
    contentType: "application/json",
    retentionDays: null,
  })
  await step("개발 로그인·개발 헤더 거부", async () => {
    await expectError(clientFor(() => ({})).devAccounts(), 403, "FORBIDDEN")
    await expectError(clientFor(() => ({})).devLoginUser("usr_minsu"), 403, "FORBIDDEN")
    const seedHeader = clientFor(() => ({ userId: "usr_minsu" }))
    await expectError(seedHeader.myBookings(), 401, "UNAUTHENTICATED")
    await expectError(clientFor(() => ({ operatorId: "opr_futsal_a" })).owner.facilities(), 401, "UNAUTHENTICATED")
    return "dev/accounts 403, dev/login 403, x-ownd-user·x-ownd-operator 401"
  })
  await step("잘못된 토큰(다른 프로젝트 aud) 401", async () => {
    await expectError(clientFor(() => ({ idToken: signToken({ project: "someone-else", claims: { sub: "e2e-consumer-uid" } }) })).myBookings(), 401, "UNAUTHENTICATED")
    return "aud·iss 불일치 거절"
  })
  let sessionId = ""
  let userId = ""
  await step("소비자 가입(이름 필요) → 재로그인 같은 사용자", async () => {
    const e = await expectError(consumer.consumerSession({}), 400, "VALIDATION_FAILED")
    assert(e.error.details?.needsProfile === true, "needsProfile")
    const a = await consumer.consumerSession({ displayName: "이투이", appVersion: "e2e" })
    const b = await consumer.consumerSession({})
    assert(a.user.userId === b.user.userId && a.user.userId.startsWith("usr_"), "같은 uid → 같은 사용자")
    sessionId = b.session.sessionId
    userId = a.user.userId
    return `${a.user.userId} · 세션 ${a.session.sessionId} → ${b.session.sessionId}`
  })
  let facilityId = ""
  let changeId = ""
  await step("새 사장님: 시설 0개, 시드 시설 거부, 소비자 토큰으로 사장님 API 거부", async () => {
    await expectError(owner.owner.facilities(), 401, "UNAUTHENTICATED") // 가입 전
    const r = await owner.ownerSession({ displayName: "이투이 사장님" })
    assert(r.facilityIds.length === 0, "멤버십 0")
    assert((await owner.owner.facilities()).items.length === 0, "목록 0")
    const seedFacility = (await consumer.listFacilities({})).items[0]!.facilityId
    await expectError(owner.owner.dashboard(seedFacility, { from: "2026-10-01", to: "2026-10-02" }), 403, "FORBIDDEN")
    await expectError(owner.owner.regionSegments(seedFacility, { from: "2026-10-01", to: "2026-10-02" }), 403, "FORBIDDEN")
    await expectError(consumer.owner.facilities(), 401, "UNAUTHENTICATED")
    return `operator ${r.operator.operatorId}, 시드 시설 ${seedFacility} 접근 403`
  })
  await step("사장님 시설·공간·슬롯 등록(본인 시설만 관리)", async () => {
    const all = { open: "06:00", close: "23:00" }
    const f = await owner.owner.createFacility({ name: "E2E 성동 테니스", ownership: "PRIVATE", address: "서울 성동구 E2E로 1", regionCode: "SEOUL_SEONGDONG", regionLabel: "성동구", location: { lat: 37.545, lng: 127.045 }, sports: ["TENNIS"], description: "격리 검증용", parkingInfo: "", amenities: ["PARKING"], imageKeys: [], externalBookingUrl: null, operatingHours: { "0": all, "1": all, "2": all, "3": all, "4": all, "5": all, "6": all } })
    facilityId = f.facilityId
    const sp = await owner.owner.createSpace(f.facilityId, { name: "코트 1", sport: "TENNIS", capacity: 4, indoor: false, attributes: {} })
    const tomorrow = new Date(Date.now() + 86400000).toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })
    const g = await owner.owner.generateSlots(sp.spaceId, { fromDate: tomorrow, toDate: tomorrow, startTimes: ["10:00", "11:00"], durationMinutes: 60, price: { amount: 1000, currency: "KRW" } })
    const facs = await owner.ownerSession({})
    assert(facs.facilityIds.includes(f.facilityId) && facs.facilityIds.length === 1, "멤버십 1")
    const log = await owner.owner.changeLog(f.facilityId)
    changeId = log.items.find((c) => c.targetType === "SPACE")?.changeId ?? log.items[0]!.changeId
    return `${f.facilityId} · 슬롯 ${g.created.length}`
  })
  let executionId = ""
  await step("소비자 검색 → 실제 노출·클릭 이벤트(분석 호출자: 공용 클라이언트 sendEvents)", async () => {
    const conv = await consumer.createConversation(sessionId)
    const t1 = await consumer.postTurn(conv.conversationId, { sessionId, text: "성동구에서 4명이 테니스 칠 건데 너무 비싸지 않은 곳", idempotencyKey: crypto.randomUUID() })
    const t2 = await consumer.postTurn(conv.conversationId, { sessionId, text: "좀 더 저렴한 곳", idempotencyKey: crypto.randomUUID() })
    const exe = t2.execution!
    executionId = exe.execution.executionId
    const cand = exe.candidates.find((c) => c.facilityId === facilityId)
    assert(cand, `새 시설 후보 없음(후보 ${exe.candidates.length})`)
    const at = new Date().toISOString()
    const ev = (type: string, extra: Record<string, unknown> = {}) => ({ eventId: crypto.randomUUID(), type, sessionId, occurredAt: at, executionId, candidateId: cand.candidateId, appVersion: "e2e", props: {}, ...extra })
    const r = await consumer.sendEvents([ev("search_results_viewed", { candidateId: null }), ev("facility_impression"), ev("facility_clicked", { facilityId })] as never)
    const dup = await consumer.sendEvents([{ ...ev("facility_impression"), eventId: r.accepted[1]! }] as never)
    assert(r.accepted.length === 3 && dup.duplicates.length === 1, JSON.stringify({ r, dup }))
    assert(t1.execution!.execution.executionId !== executionId, "실행 분리")
    return `실행 ${executionId} · 수락 ${r.accepted.length} · 재전송 중복 ${dup.duplicates.length} · user ${userId}`
  })
  await step("사장님 분석: 대시보드 노출·클릭·우선순위 수요·지역 공급", async () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })
    const d = await owner.owner.dashboard(facilityId, { from: today, to: today })
    assert(d.totals.impressions.numerator === 1 && d.totals.clicks.numerator === 1, JSON.stringify({ i: d.totals.impressions, c: d.totals.clicks }))
    const cheap = d.exposedDemand.find((x) => x.facet === "cheapness")
    assert(cheap?.mode === "RANK" && cheap.priority === "MEDIUM" && cheap.avgNormalizedWeight !== null, JSON.stringify(cheap))
    assert(d.regionDemand?.supply && d.regionDemand.executions >= 2, "지역 공급")
    return `노출 1 · 클릭 1 · ${cheap.label} 가중치 ${cheap.avgNormalizedWeight} · 지역 검색 ${d.regionDemand.executions}`
  })
  await step("사장님 분석: 지역 종목×시간대 구간(검색 수정 포함)", async () => {
    const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Seoul" })
    const r = await owner.owner.regionSegments(facilityId, { from: today, to: today })
    const t = r.segments.find((x) => x.sport === "TENNIS" && x.timeBand === "ANY")
    assert(t && t.metrics.executions.numerator === 2 && t.metrics.revisedConversations.numerator === 1 && t.metrics.exposedExecutions.numerator === 1, JSON.stringify(r.segments))
    return `${r.regionLabel} TENNIS/ANY 검색 2 · 노출 실행 1 · 수정 대화 1`
  })
  await step("사장님 분석: 변경 전후(본인 시설만)", async () => {
    const r = await owner.owner.changeImpact(facilityId, changeId, 14)
    assert(r.windowDays === 14 && !r.comparable && r.caveats.length >= 2, JSON.stringify(r.caveats))
    const other = clientFor(() => ({ idToken: tokenFor("e2e-owner-2") }))
    await other.ownerSession({ displayName: "다른 사장님" })
    await expectError(other.owner.changeImpact(facilityId, changeId, 14), 403, "FORBIDDEN")
    return `${r.before.from}~${r.before.to} vs ${r.after.from}~${r.after.to} · 다른 사장님 403`
  })
} finally {
  server.kill("SIGTERM")
}
const pass = results.filter((r) => r.ok).length
const lines = [`# 인증·분석 호출자 격리 E2E`, "", `실행: ${new Date().toISOString()} · 임시 DB·포트 ${port} · OWND_AUTH=firebase(테스트 전용 자체 서명 키) · 실제 Firebase/AWS 호출 없음`, `결과: ${pass}/${results.length}`, "", ...results.map((r) => `- ${r.ok ? "✅" : "❌"} ${r.name} — ${r.detail}`)]
console.log(lines.join("\n"))
if (process.argv[2]) writeFileSync(process.argv[2], lines.join("\n") + "\n")
if (pass !== results.length) {
  if (serverErr) console.error(serverErr.slice(-2000))
  process.exitCode = 1
}

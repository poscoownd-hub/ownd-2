// 오운디 로컬 서버 (node:http, 포트 8787). contract/api.ts 라우트 표를 그대로 구현한다.
// 실행: npm run server   (먼저 npm run seed)
// 인증: OWND_AUTH=firebase면 Firebase ID 토큰(Bearer), dev면 개발용 x-ownd-user / x-ownd-operator 헤더.
// Expo 웹 미리보기용 CORS, /media 정적 제공(시드 이미지·업로드 사진).

import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { readFile } from "node:fs/promises"
import { dirname, extname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { loadConfig } from "../../packages/core/src/config.ts"
import { createContainer } from "../../packages/core/src/container.ts"
import { OwndError, ERROR_CODE, type ApiError } from "../../packages/core/src/contract/errors.ts"
import type { DevPgCheckout } from "../../packages/core/src/contract/api.ts"
import { ConstraintViolationError } from "../../packages/core/src/ports/repository.ts"
import * as accounts from "../../packages/core/src/services/accounts.ts"
import * as facilities from "../../packages/core/src/services/facilities.ts"
import * as search from "../../packages/core/src/services/search.ts"
import * as placeRanking from "../../packages/core/src/services/placeRanking.ts"
import { homeSearch } from "../../packages/core/src/services/homeSearch.ts"
import { JevHttpClient } from "../../packages/core/src/adapters/jev/jevHttpClient.ts"
import * as events from "../../packages/core/src/services/events.ts"
import * as bookings from "../../packages/core/src/services/bookings.ts"
import * as reviews from "../../packages/core/src/services/reviews.ts"
import * as metrics from "../../packages/core/src/services/metrics.ts"
import * as social from "../../packages/core/src/services/social.ts"
import * as community from "../../packages/core/src/services/community.ts"
import * as messaging from "../../packages/core/src/services/messaging.ts"
import * as schoolReservations from "../../packages/core/src/services/schoolReservations.ts"
import * as workoutLogs from "../../packages/core/src/services/workoutLogs.ts"
import * as publicSports from "../../packages/core/src/services/publicSports.ts"
import * as segments from "../../packages/core/src/services/segments.ts"
import * as auth from "../../packages/core/src/services/auth.ts"
import * as inquiries from "../../packages/core/src/services/inquiries.ts"
import * as notifications from "../../packages/core/src/services/notifications.ts"
import { lookupAddress } from "../../packages/core/src/services/addressLookup.ts"
import { KakaoAddressSearch } from "../../packages/core/src/adapters/kakao/kakaoLocal.ts"
import { FirebaseCertStore } from "../../packages/core/src/services/firebaseCerts.ts"
import { refreshFirebaseCerts } from "./firebaseCertRefresher.ts"
import type { AuthConfigRes } from "../../packages/core/src/contract/api.ts"
import { describeDotEnv, loadDotEnv } from "../../packages/core/src/env.ts"
import { assertMembership, type Viewer } from "../../packages/core/src/services/context.ts"
import { flatProviderStatus, loadProviders, providerStatus } from "../../packages/core/src/providers.ts"
import type { PublicConfigRes } from "../../packages/core/src/contract/publicSports.ts"

// v3: 루트 .env 로딩(프로세스 환경변수 우선). 값은 출력하지 않고 키 개수만 남긴다
const dotenv = loadDotEnv()
const config = loadConfig()
const providers = loadProviders()
const container = createContainer(config)
const { ctx, devPg } = container
// 실제 인증: Firebase ID 토큰. 공개 인증서는 별도 non-VPC 갱신 함수가 쓴 저장소 사본(auth/firebase-certs.json)에서 읽는다(만료 시 fail closed)
const verifier: auth.AuthVerifier | null = config.authMode === "firebase"
  ? { projectId: config.firebaseProjectId!, certStore: new FirebaseCertStore(ctx.storage, { clock: () => ctx.clock.now() }) }
  : null
// 로컬 서버(로컬 객체 저장소)에는 운영의 인증서 갱신 함수가 없으므로, firebase 모드면 이 서버가 같은 갱신 코드로 직접 받아 둔다(시작 시 + 30분마다).
// 운영(S3)은 별도 갱신 함수가 쓰므로 여기서 하지 않는다. 실패하면 기존 사본의 유효기간까지만 쓰고 이후 로그인은 거부된다(fail closed).
if (config.authMode === "firebase" && config.objectStorage === "local") {
  const refresh = () =>
    refreshFirebaseCerts({ storage: ctx.storage })
      .then((r) => console.log(`  firebase 인증서 갱신: 키 ${r.kids}개, 만료 ${r.expiresAt}`))
      .catch((e) => console.error("firebase 인증서 갱신 실패", e instanceof Error ? e.message : e))
  void refresh()
  setInterval(() => void refresh(), 30 * 60_000).unref()
}
function requireDevLogin() {
  if (config.authMode !== "dev") throw new OwndError("FORBIDDEN", "개발용 로그인이 꺼져 있어요. 이메일로 로그인해주세요.")
}
function requireFirebase(): auth.AuthVerifier {
  if (!verifier) throw new OwndError("EXTERNAL_NOT_CONNECTED", "이 서버는 개발용 로그인 모드예요(OWND_AUTH=firebase 필요).")
  return verifier
}

// 테스트 PG → 서버 웹훅: 실제 PG처럼 HTTP로 자기 자신의 /api/pg/webhook을 호출한다
if (devPg) {
  devPg.webhookSender = async (headers, rawBody) => {
    const res = await fetch(`${config.selfBaseUrl}/api/pg/webhook`, { method: "POST", headers, body: rawBody })
    if (!res.ok) {
      const text = await res.text()
      throw new OwndError("INTERNAL", `테스트 PG 웹훅 처리 실패 (${res.status})`, { response: text.slice(0, 300) })
    }
  }
}

interface Req {
  method: string
  path: string
  query: URLSearchParams
  params: Record<string, string>
  headers: Record<string, string | undefined>
  rawBody: string
  body: any // eslint-disable-line @typescript-eslint/no-explicit-any
  userId: () => Promise<string>
  operatorId: () => Promise<string>
  /** 인증된 이용자/사업자를 서비스의 Viewer 모양으로 */
  asUser: () => Promise<Viewer>
  asOperator: () => Promise<Viewer>
  /** 쿼리 값(없으면 undefined) */
  q: (key: string) => string | undefined
}
type Handler = (r: Req) => Promise<unknown>
interface Route {
  method: string
  pattern: RegExp
  keys: string[]
  handler: Handler
  raw?: boolean
  /** 요청 본문 최대 바이트(기본 1MB). 사진 업로드만 늘린다 */
  maxBody?: number
}
const routes: Route[] = []
function route(method: string, path: string, handler: Handler, raw = false, maxBody?: number) {
  const keys: string[] = []
  const pattern = new RegExp(
    "^" +
      path.replace(/:([a-zA-Z]+)/g, (_m, k) => {
        keys.push(k)
        return "([^/]+)"
      }) +
      "$",
  )
  routes.push({ method, pattern, keys, handler, raw, maxBody })
}

// ── 개발용 계정·상태 ──────────────────────────────────────
route("GET", "/api/health", async () => ({ ok: true }))
route("GET", "/api/dev/status", async () => ({
  adapters: container.adapters,
  config: { platformFeeKrw: config.platformFeeKrw, bookingHoldMinutes: config.bookingHoldMinutes, metricsMinSample: config.metricsMinSample },
  clockOffsetMinutes: Math.round(ctx.clock.offsetMs / 60000),
  serverNow: ctx.clock.now().toISOString(),
}))
route("GET", "/api/dev/accounts", async () => {
  requireDevLogin()
  return accounts.devAccounts(ctx)
})
// v3: 외부 제공자 설정 상태(비밀값 없음)
route("GET", "/api/dev/providers", async () => ({ providers: providerStatus(providers), dotenv: describeDotEnv(dotenv) }))
route("POST", "/api/dev/login/user", async (r) => {
  requireDevLogin()
  return accounts.devLoginUser(ctx, String(r.body?.userId ?? ""), String(r.body?.appVersion ?? "consumer-web@local"))
})
route("POST", "/api/dev/login/operator", async (r) => {
  requireDevLogin()
  return accounts.devLoginOperator(ctx, String(r.body?.operatorId ?? ""))
})
// v5 실제 인증
route("GET", "/api/auth/config", async (): Promise<AuthConfigRes> => ({ mode: config.authMode, devLogin: config.authMode === "dev", firebaseProjectId: config.firebaseProjectId ?? null }))
route("POST", "/api/auth/consumer/session", async (r) => auth.consumerSession(ctx, requireFirebase(), r.headers.authorization, r.body ?? {}))
route("POST", "/api/auth/owner/session", async (r) => auth.ownerSession(ctx, requireFirebase(), r.headers.authorization, r.body ?? {}))
route("GET", "/api/sync/version", async () => ({ version: await ctx.repo.syncVersion() }))
// 개발용 서버 시계 이동(통합 시나리오의 '이용 완료' 재현). OWND_DEV_CLOCK=false면 비활성
route("GET", "/api/dev/clock", async () => ({ offsetMinutes: Math.round(ctx.clock.offsetMs / 60000), now: ctx.clock.now().toISOString(), enabled: config.devClockEnabled }))
route("POST", "/api/dev/clock", async (r) => {
  if (!config.devClockEnabled || config.authMode === "firebase") throw new OwndError("FORBIDDEN", "개발용 시계 이동이 꺼져 있어요.")
  const m = Number(r.body?.offsetMinutes ?? 0)
  if (!Number.isFinite(m) || Math.abs(m) > 60 * 24 * 30) throw new OwndError("VALIDATION_FAILED", "offsetMinutes는 ±30일 이내예요.")
  ctx.clock.offsetMs = Math.round(m) * 60000
  return { offsetMinutes: Math.round(m), now: ctx.clock.now().toISOString() }
})

// ── 소비자: 시설 ──────────────────────────────────────────
route("GET", "/api/facilities", async (r) => facilities.listFacilities(ctx, {
    sport: r.q("sport"),
    region: r.q("region"),
    lat: r.query.get("lat") ? Number(r.query.get("lat")) : undefined,
    lng: r.query.get("lng") ? Number(r.query.get("lng")) : undefined,
  }))
route("GET", "/api/facilities/:facilityId", async (r) => facilities.getFacilityDetail(ctx, r.params.facilityId))
route("GET", "/api/facilities/:facilityId/slots", async (r) => facilities.getSlots(ctx, r.params.facilityId, (r.q("date") ?? "")))

// ── v3 외부 스포츠 자원(로그인 불필요, 읽기 전용) ─────────
const num = (v: string | null) => (v === null || v === "" ? undefined : Number(v))
route("GET", "/api/places", async (r) => {
  const kind = r.query.get("kind")
  if (kind && !["FACILITY", "PROGRAM", "PARKING"].includes(kind)) throw new OwndError("VALIDATION_FAILED", "kind는 FACILITY|PROGRAM|PARKING 중 하나예요.")
  const include = ((r.q("include") ?? "")).split(",").filter((x): x is "ownd" | "external" => x === "ownd" || x === "external")
  return publicSports.places(ctx, {
    sport: r.q("sport"),
    region: r.q("region"),
    q: r.q("q"),
    kind: (kind ?? undefined) as "FACILITY" | "PROGRAM" | "PARKING" | undefined,
    lat: num(r.query.get("lat")),
    lng: num(r.query.get("lng")),
    radiusKm: num(r.query.get("radiusKm")),
    include,
    limit: num(r.query.get("limit")),
  })
})
route("GET", "/api/places/external/:listingId", async (r) => publicSports.externalPlaceDetail(ctx, r.params.listingId))
route("GET", "/api/parking/nearby", async (r) => publicSports.nearbyParking(ctx, { lat: Number(r.query.get("lat")), lng: Number(r.query.get("lng")) }, num(r.query.get("radiusKm"))))
route("GET", "/api/booking-channels", async () => publicSports.bookingChannels())
// 웹 지도 공개 키(카카오 JavaScript 키, 도메인 등록 제한 전제)와 제공자 상태만. REST 키(KAKAO_MAPS_REST_API_KEY)·네이티브 앱 키는 절대 내보내지 않는다
route("GET", "/api/public/config", async (): Promise<PublicConfigRes> => ({
  maps: {
    kakaoJavascriptKey: providers.kakaoJavascript.info.state === "configured" ? providers.kakaoJavascript.key : null,
    webState: providers.kakaoJavascript.info.state,
    nativeNote: "Android·iOS 앱은 카카오 지도 JavaScript SDK를 앱 안 WebView로 연다(문서 원점 = API 원점, 카카오 콘솔 JavaScript SDK 도메인 등록 필요). 네이티브 지도 SDK·앱 키는 쓰지 않음",
  },
  providers: flatProviderStatus(providers),
  booking: { flow: ctx.config.bookingFlow ?? "payment" },
}))

// ── 소비자: 검색 ──────────────────────────────────────────
// (v10) 홈 장소 검색: Jev 직접 재정렬 + 대화·턴·조건·실행·장소 후보·후보 공급 요약 기록(services/homeSearch.ts)
route("POST", "/api/search/home", async (r) => homeSearch(ctx, await r.userId(), r.body ?? {}, new JevHttpClient(config.jevBaseUrl, { apiKey: config.jevApiKey })))
route("POST", "/api/search/conversations", async (r) => search.createConversation(ctx, await r.userId(), String(r.body?.sessionId ?? "")))
route("GET", "/api/search/conversations/:id", async (r) => search.getConversation(ctx, await r.userId(), r.params.id))
route("POST", "/api/search/conversations/:id/turns", async (r) => search.postTurn(ctx, await r.userId(), r.params.id, r.body ?? {}))
route("GET", "/api/search/executions/:id", async (r) => search.getExecution(ctx, await r.userId(), r.params.id))
// 홈 검색: 대화 조건으로 오운디·공공·카카오 장소 재정렬(카카오 장소는 저장하지 않음)
route("POST", "/api/search/conversations/:id/place-ranking", async (r) => placeRanking.rankPlaces(ctx, await r.userId(), r.params.id, r.body ?? {}))

// ── 소비자: 이벤트 ────────────────────────────────────────
route("POST", "/api/events", async (r) => events.ingestEvents(ctx, await r.userId(), r.body?.events))

// ── 소비자: 예약·결제·리뷰 ────────────────────────────────
route("POST", "/api/bookings", async (r) => bookings.createBooking(ctx, await r.userId(), r.body ?? {}))
route("GET", "/api/me/bookings", async (r) => ({ items: await bookings.myBookings(ctx, await r.userId()) }))
// (v9) 앱 알림 — 이용자
route("GET", "/api/me/notifications", async (r) => notifications.listNotifications(ctx, await r.asUser()))
route("POST", "/api/me/notifications/read", async (r) => notifications.markNotificationsRead(ctx, await r.asUser(), r.body ?? {}))
route("GET", "/api/bookings/:id", async (r) => bookings.getBooking(ctx, await r.asUser(), r.params.id))
route("POST", "/api/bookings/:id/payments", async (r) => bookings.startPayment(ctx, await r.userId(), r.params.id, r.body ?? {}))
route("POST", "/api/bookings/:id/cancel", async (r) => bookings.cancelBooking(ctx, await r.asUser(), r.params.id, r.body ?? {}))
route("POST", "/api/bookings/:id/review", async (r) => reviews.createReview(ctx, await r.userId(), r.params.id, r.body ?? {}))
route("POST", "/api/bookings/:id/reschedule", async (r) => bookings.rescheduleBooking(ctx, await r.asUser(), r.params.id, r.body ?? {}))
// (v6 D5) 시설 문의 — 이용자
route("POST", "/api/me/inquiries", async (r) => inquiries.createInquiry(ctx, await r.userId(), r.body ?? {}))
route("GET", "/api/me/inquiries", async (r) => inquiries.myInquiries(ctx, await r.userId()))
route("GET", "/api/me/inquiries/:inquiryId", async (r) => inquiries.getInquiry(ctx, await r.asUser(), r.params.inquiryId))
route("POST", "/api/me/inquiries/:inquiryId/messages", async (r) => inquiries.addInquiryMessage(ctx, await r.asUser(), r.params.inquiryId, r.body ?? {}))
route("POST", "/api/me/inquiries/:inquiryId/close", async (r) => inquiries.closeInquiry(ctx, await r.asUser(), r.params.inquiryId))

// ── 개발용 테스트 PG (실제 PG 아님) ───────────────────────
function requireDevPg() {
  if (!devPg) throw new OwndError("EXTERNAL_NOT_CONNECTED", "테스트 PG가 꺼져 있어요(OWND_PG=dev-test 필요).")
  return devPg
}
async function checkoutInfo(ref: string): Promise<DevPgCheckout> {
  const t = await requireDevPg().checkout(ref)
  return {
    pgReference: t.pgReference,
    amount: t.amount,
    bookingId: t.bookingId,
    status: t.status === "CANCELLED" ? "FAILED" : t.status,
    notice: t.status === "CANCELLED" ? "테스트 결제 · 결제 대기 시간이 지나 취소됐어요 (실제 결제 아님)" : "테스트 결제 · 실제 결제가 이루어지지 않습니다",
  }
}
/**
 * 테스트 PG 화면 조작 권한. dev 모드(격리 개발)는 기존대로 참조 번호만으로 동작한다.
 * firebase 모드에서는 인증된 소비자가 자기 예약의 결제일 때만 허용한다(실제 PG 아님 — 승인·실패는 테스트 결제 흉내).
 */
async function assertDevPgOwner(r: Req, ref: string): Promise<void> {
  if (!verifier) return
  const userId = await r.userId()
  const t = await requireDevPg().checkout(ref)
  const booking = await ctx.repo.read((s) => s.get("bookings", { bookingId: t.bookingId }))
  if (!booking || booking.userId !== userId) throw new OwndError("FORBIDDEN", "내 예약의 테스트 결제만 진행할 수 있어요.")
}
route("GET", "/api/dev-pg/checkout/:ref", async (r) => {
  await assertDevPgOwner(r, r.params.ref)
  const info = await checkoutInfo(r.params.ref)
  if ((r.headers.accept ?? "").includes("text/html")) return { __html: checkoutHtml(info) }
  return info
})
route("POST", "/api/dev-pg/checkout/:ref/approve", async (r) => {
  await assertDevPgOwner(r, r.params.ref)
  const t = await requireDevPg().decide(r.params.ref, "APPROVED")
  return { redirect: `/bookings/${t.bookingId}?payment=approved` }
})
route("POST", "/api/dev-pg/checkout/:ref/fail", async (r) => {
  await assertDevPgOwner(r, r.params.ref)
  const t = await requireDevPg().decide(r.params.ref, "FAILED")
  return { redirect: `/bookings/${t.bookingId}?payment=failed` }
})
route("POST", "/api/dev-pg/checkout/:ref/resend-webhook", async (r) => {
  await assertDevPgOwner(r, r.params.ref)
  await requireDevPg().resendWebhook(r.params.ref)
  return { resent: true }
})
route("POST", "/api/pg/webhook", async (r) => bookings.handlePgWebhook(ctx, r.headers, r.rawBody), true)

// ── 사장님 ────────────────────────────────────────────────
route("GET", "/api/owner/facilities", async (r) => ({ items: await facilities.ownerFacilities(ctx, await r.operatorId()) }))
route("POST", "/api/owner/facilities", async (r) => facilities.createFacility(ctx, await r.operatorId(), r.body ?? {}))
route("PATCH", "/api/owner/facilities/:facilityId", async (r) => facilities.updateFacility(ctx, await r.operatorId(), r.params.facilityId, r.body ?? {}))
route("GET", "/api/owner/facilities/:facilityId/policy", async (r) => facilities.getPolicy(ctx, await r.operatorId(), r.params.facilityId))
route("PUT", "/api/owner/facilities/:facilityId/policy", async (r) => facilities.updatePolicy(ctx, await r.operatorId(), r.params.facilityId, r.body ?? {}))
route("GET", "/api/owner/facilities/:facilityId/spaces", async (r) => ({ items: await facilities.ownerSpaces(ctx, await r.operatorId(), r.params.facilityId) }))
route("POST", "/api/owner/facilities/:facilityId/spaces", async (r) => facilities.createSpace(ctx, await r.operatorId(), r.params.facilityId, r.body ?? {}))
route("PATCH", "/api/owner/spaces/:spaceId", async (r) => facilities.updateSpace(ctx, await r.operatorId(), r.params.spaceId, r.body ?? {}))
route("GET", "/api/owner/facilities/:facilityId/slots", async (r) =>
  ({ items: await facilities.ownerSlots(ctx, await r.operatorId(), r.params.facilityId, { from: (r.q("from") ?? ""), to: (r.q("to") ?? ""), spaceId: r.q("spaceId") }) }),
)
route("POST", "/api/owner/spaces/:spaceId/slots/generate", async (r) => facilities.generateSlots(ctx, await r.operatorId(), r.params.spaceId, r.body ?? {}))
route("POST", "/api/owner/slots/prices", async (r) => facilities.setPrices(ctx, await r.operatorId(), r.body ?? {}))
route("POST", "/api/owner/slots/:slotId/block", async (r) => facilities.blockSlot(ctx, await r.operatorId(), r.params.slotId, r.body?.reason))
route("POST", "/api/owner/slots/:slotId/unblock", async (r) => facilities.unblockSlot(ctx, await r.operatorId(), r.params.slotId))
route("GET", "/api/owner/facilities/:facilityId/change-log", async (r) => ({ items: await facilities.changeLog(ctx, await r.operatorId(), r.params.facilityId) }))
route("GET", "/api/owner/facilities/:facilityId/bookings", async (r) =>
  ({ items: await bookings.ownerBookings(ctx, await r.operatorId(), r.params.facilityId, { from: r.q("from"), to: r.q("to"), status: r.q("status"), needsUsage: r.query.get("needsUsage") === "1" }) }),
)
route("GET", "/api/owner/bookings/:bookingId", async (r) => bookings.getBooking(ctx, await r.asOperator(), r.params.bookingId))
route("POST", "/api/owner/bookings/:bookingId/cancel", async (r) => bookings.cancelBooking(ctx, await r.asOperator(), r.params.bookingId, r.body ?? {}))
// (승인제) 신청 승인·거절
route("POST", "/api/owner/bookings/:bookingId/approve", async (r) => bookings.approveBooking(ctx, await r.operatorId(), r.params.bookingId))
route("POST", "/api/owner/bookings/:bookingId/reject", async (r) => bookings.rejectBooking(ctx, await r.operatorId(), r.params.bookingId, { reason: r.body?.reason ?? null }))
route("POST", "/api/owner/bookings/:bookingId/usage", async (r) => bookings.recordUsage(ctx, await r.operatorId(), r.params.bookingId, r.body?.status))
route("POST", "/api/owner/bookings/:bookingId/reschedule", async (r) => bookings.rescheduleBooking(ctx, await r.asOperator(), r.params.bookingId, r.body ?? {}))
// (v6) 주소 → 좌표 후보. REST 키가 이 프로세스에 있을 때만(로컬 .env). AWS 앱 API 함수에는 키를 두지 않는다 → 501, 실제 호출은 VPC 밖 주소 검색 함수
const addressSearch = providers.kakaoRest.key ? new KakaoAddressSearch(providers.kakaoRest.key) : null
route("GET", "/api/owner/geo/address", async (r) => {
  await r.operatorId()
  return lookupAddress(addressSearch, r.query.get("query"))
})
// (v9) 앱 알림 — 사업자
route("GET", "/api/owner/notifications", async (r) => notifications.listNotifications(ctx, await r.asOperator()))
route("POST", "/api/owner/notifications/read", async (r) => notifications.markNotificationsRead(ctx, await r.asOperator(), r.body ?? {}))
// (v6 D5) 시설 문의 — 사업자
route("GET", "/api/owner/facilities/:facilityId/inquiries", async (r) => inquiries.ownerInquiries(ctx, await r.operatorId(), r.params.facilityId, r.query.get("status")))
route("GET", "/api/owner/inquiries/:inquiryId", async (r) => inquiries.getInquiry(ctx, await r.asOperator(), r.params.inquiryId))
route("POST", "/api/owner/inquiries/:inquiryId/messages", async (r) => inquiries.addInquiryMessage(ctx, await r.asOperator(), r.params.inquiryId, r.body ?? {}))
route("POST", "/api/owner/inquiries/:inquiryId/close", async (r) => inquiries.closeInquiry(ctx, await r.asOperator(), r.params.inquiryId))
route("GET", "/api/owner/facilities/:facilityId/reviews", async (r) => reviews.ownerReviews(ctx, await r.operatorId(), r.params.facilityId))
route("POST", "/api/owner/reviews/:reviewId/reply", async (r) => reviews.replyReview(ctx, await r.operatorId(), r.params.reviewId, r.body?.body))
route("POST", "/api/owner/facilities/:facilityId/metrics/recompute", async (r) => metrics.recomputeForOperator(ctx, await r.operatorId(), r.params.facilityId, String(r.body?.from ?? ""), String(r.body?.to ?? "")))
route("GET", "/api/owner/facilities/:facilityId/dashboard", async (r) =>
  metrics.dashboard(ctx, await r.operatorId(), r.params.facilityId, { from: (r.q("from") ?? ""), to: (r.q("to") ?? ""), spaceId: r.q("spaceId") }),
)
route("GET", "/api/owner/facilities/:facilityId/today", async (r) => metrics.today(ctx, await r.operatorId(), r.params.facilityId))
// v4: 지역×종목×시간 검색·공급 집계(지역 전체 지표), 변경 전후 평가
route("GET", "/api/owner/facilities/:facilityId/region-segments", async (r) => segments.regionSegments(ctx, await r.operatorId(), r.params.facilityId, { from: (r.q("from") ?? ""), to: (r.q("to") ?? "") }))
route("GET", "/api/owner/facilities/:facilityId/change-log/:changeId/impact", async (r) =>
  metrics.changeImpact(ctx, await r.operatorId(), r.params.facilityId, r.params.changeId, { windowDays: r.query.get("windowDays") ? Number(r.query.get("windowDays")) : undefined }),
)
route("GET", "/api/owner/facilities/:facilityId/external-matches", async (r) => {
  const operatorId = await r.operatorId()
  await ctx.repo.read((s) => assertMembership(s, operatorId, r.params.facilityId))
  return publicSports.ownerExternalMatches(ctx, r.params.facilityId)
})

// ── v2 소셜 (contract/social.ts) — 모두 x-ownd-user 필요 ─────
route("GET", "/api/feed", async (r) => social.feed(ctx, await r.userId(), r.query.get("tab") ?? "recommended", r.query.get("cursor")))
route("GET", "/api/facilities/:facilityId/reviews", async (r) => social.facilityReviews(ctx, await r.userId(), r.params.facilityId, r.query.get("cursor")))
route("POST", "/api/facilities/:facilityId/save", async (r) => social.saveFacility(ctx, await r.userId(), r.params.facilityId))
route("DELETE", "/api/facilities/:facilityId/save", async (r) => social.unsaveFacility(ctx, await r.userId(), r.params.facilityId))
route("GET", "/api/users/:userId/profile", async (r) => social.userProfile(ctx, await r.userId(), r.params.userId))
route("GET", "/api/users/:userId/reviews", async (r) => social.userReviews(ctx, await r.userId(), r.params.userId, r.query.get("cursor")))
route("GET", "/api/users/:userId/followers", async (r) => social.followers(ctx, await r.userId(), r.params.userId))
route("GET", "/api/users/:userId/following", async (r) => social.following(ctx, await r.userId(), r.params.userId))
route("POST", "/api/users/:userId/follow", async (r) => social.follow(ctx, await r.userId(), r.params.userId))
route("DELETE", "/api/users/:userId/follow", async (r) => social.unfollow(ctx, await r.userId(), r.params.userId))
route("GET", "/api/me/profile", async (r) => social.myProfile(ctx, await r.userId()))
route("PATCH", "/api/me/profile", async (r) => social.updateMyProfile(ctx, await r.userId(), r.body ?? {}))
route("GET", "/api/me/saved", async (r) => social.savedFacilities(ctx, await r.userId()))
route("POST", "/api/reviews/:reviewId/like", async (r) => social.likeReview(ctx, await r.userId(), r.params.reviewId))
route("DELETE", "/api/reviews/:reviewId/like", async (r) => social.unlikeReview(ctx, await r.userId(), r.params.reviewId))
route("GET", "/api/reviews/:reviewId/comments", async (r) => social.listComments(ctx, await r.userId(), r.params.reviewId))
route("POST", "/api/reviews/:reviewId/comments", async (r) => social.addComment(ctx, await r.userId(), r.params.reviewId, r.body?.body))
route("DELETE", "/api/comments/:commentId", async (r) => social.deleteComment(ctx, await r.userId(), r.params.commentId))
// v11 커뮤니티 게시판
route("GET", "/api/me/community-posts", async (r) => community.listMyPosts(ctx, await r.userId(), r.query.get("cursor")))
route("GET", "/api/community/posts", async (r) => community.listPosts(ctx, await r.userId(), (r.query.get("category") as import("../../packages/core/src/contract/social.ts").CommunityCategory | null) ?? undefined, r.query.get("cursor")))
route("POST", "/api/community/posts", async (r) => community.createPost(ctx, await r.userId(), r.body ?? {}))
route("GET", "/api/community/posts/:postId", async (r) => community.getPost(ctx, await r.userId(), r.params.postId))
route("PATCH", "/api/community/posts/:postId", async (r) => community.updatePost(ctx, await r.userId(), r.params.postId, r.body ?? {}))
route("DELETE", "/api/community/posts/:postId", async (r) => community.deletePost(ctx, await r.userId(), r.params.postId))
route("POST", "/api/community/posts/:postId/reactions", async (r) => community.reactToPost(ctx, await r.userId(), r.params.postId, r.body ?? {}))
route("GET", "/api/community/posts/:postId/comments", async (r) => community.postComments(ctx, await r.userId(), r.params.postId))
route("POST", "/api/community/posts/:postId/comments", async (r) => community.addPostComment(ctx, await r.userId(), r.params.postId, r.body?.body))
route("DELETE", "/api/community/posts/:postId/comments/:commentId", async (r) => community.deletePostComment(ctx, await r.userId(), r.params.postId, r.params.commentId))
route("POST", "/api/school-reservations", async (r) => schoolReservations.createReservation(ctx, await r.userId(), r.body ?? {}))
route("GET", "/api/me/workout-logs", async (r) => workoutLogs.listWorkoutLogs(ctx, await r.userId()))
route("POST", "/api/me/workout-logs", async (r) => workoutLogs.createWorkoutLog(ctx, await r.userId(), r.body ?? {}))
route("PATCH", "/api/me/workout-logs/:logId", async (r) => workoutLogs.updateWorkoutLog(ctx, await r.userId(), r.params.logId, r.body ?? {}))
route("DELETE", "/api/me/workout-logs/:logId", async (r) => workoutLogs.deleteWorkoutLog(ctx, await r.userId(), r.params.logId))
// v11 1:1 text chat
route("GET", "/api/users/search", async (r) => messaging.searchChatUsers(ctx, await r.userId(), r.q("q") ?? ""))
route("GET", "/api/me/chats", async (r) => messaging.listChats(ctx, await r.userId()))
route("POST", "/api/chats", async (r) => messaging.startChat(ctx, await r.userId(), r.body?.userId))
route("GET", "/api/chats/:chatId/messages", async (r) => messaging.listMessages(ctx, await r.userId(), r.params.chatId))
route("POST", "/api/chats/:chatId/messages", async (r) => messaging.sendMessage(ctx, await r.userId(), r.params.chatId, r.body?.body))
route("POST", "/api/chats/:chatId/read", async (r) => messaging.markChatRead(ctx, await r.userId(), r.params.chatId))
// 사진 5MB(base64로 약 6.7MB) + JSON 여유
route("POST", "/api/uploads/review-photo", async (r) => social.uploadReviewPhoto(ctx, await r.userId(), r.body ?? {}), false, 8_000_000)
route("POST", "/api/uploads/community-photo", async (r) => community.uploadCommunityPhoto(ctx, await r.userId(), r.body ?? {}), false, 8_000_000)

// ── 객체(로컬 저장소의 미디어만) ──────────────────────────
route("GET", "/api/objects/media/:rest", async (r) => {
  const obj = await ctx.storage.get(`media/${decodeURIComponent(r.params.rest)}`)
  if (!obj) throw new OwndError("NOT_FOUND", "파일을 찾을 수 없어요.")
  return { __binary: obj }
})

// ── HTTP 처리 ─────────────────────────────────────────────
function readBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on("data", (c: Buffer) => {
      size += c.length
      if (size > maxBytes) {
        reject(new OwndError("VALIDATION_FAILED", "요청 본문이 너무 커요."))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
  res.end(JSON.stringify(body))
}

function toApiError(e: unknown): { status: number; error: ApiError } {
  if (e instanceof OwndError) return { status: e.httpStatus, error: e.toJSON() }
  if (e instanceof ConstraintViolationError) {
    if (e.constraint === "REFUND_EXCEEDS_PAYMENT") return { status: ERROR_CODE.REFUND_EXCEEDS_PAYMENT, error: { code: "REFUND_EXCEEDS_PAYMENT", message: "환불 합계가 결제 금액을 넘을 수 없어요." } }
    if (e.kind === "UNIQUE") return { status: 409, error: { code: "INVALID_STATE_TRANSITION", message: "이미 처리된 요청과 충돌했어요. 새로고침 후 다시 시도해주세요.", details: { constraint: e.constraint } } }
    return { status: 400, error: { code: "VALIDATION_FAILED", message: "저장 규칙에 맞지 않는 값이에요.", details: { constraint: e.constraint } } }
  }
  console.error(e)
  return { status: 500, error: { code: "INTERNAL", message: "서버 내부 오류가 발생했어요." } }
}

// ── CORS (로컬 개발 전용) ─────────────────────────────────
// Expo 웹 미리보기(소비자 8080·8081, 사장님 8082)가 다른 원점에서 이 API(8787)를 부른다. 로컬 개발에서만 허용하고,
// 운영에서는 실제 앱 도메인만 허용하도록 교체한다(네이티브 앱의 fetch는 CORS 대상이 아님).
// 추가 원점이 필요하면 OWND_CORS_ORIGINS="http://localhost:19006,..." (쉼표 구분).
const CORS_ORIGINS = new Set([
  ...["8080", "8081", "8082"].flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]),
  ...(process.env.OWND_CORS_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean),
])
function applyCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin
  if (!origin || !CORS_ORIGINS.has(origin)) return
  res.setHeader("access-control-allow-origin", origin)
  res.setHeader("vary", "Origin")
  res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS")
  res.setHeader("access-control-allow-headers", "content-type, authorization, x-ownd-user, x-ownd-operator")
  res.setHeader("access-control-max-age", "600")
}

// ── /media 정적 제공 ──────────────────────────────────────
// GET /media/images/<파일>     : 시드 시설 이미지(server/media/images)
// GET /media/objects/<key>     : ObjectStorage(local-fs) 객체 중 uploads/ 아래(리뷰 사진)만. 리뷰 원문·검색 원문 등은 제공하지 않는다
const MEDIA_IMAGES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../media/images")
const IMAGE_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" }
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
async function serveMedia(pathname: string, res: ServerResponse): Promise<number> {
  let rel: string
  try {
    rel = decodeURIComponent(pathname.slice("/media/".length))
  } catch {
    return sendMediaError(res, 400)
  }
  const segs = rel.split("/")
  // 경로 탈출 방지: 모든 조각이 안전한 이름이어야 한다(.., 빈 조각, 숨김 파일, 역슬래시 금지)
  if (!segs.length || segs.some((x) => !SAFE_SEGMENT.test(x) || x.includes(".."))) return sendMediaError(res, 400)
  if (segs[0] === "images" && segs.length === 2) {
    const type = IMAGE_TYPES[extname(segs[1]).toLowerCase()]
    if (!type) return sendMediaError(res, 404)
    const file = resolve(MEDIA_IMAGES_DIR, segs[1])
    if (!file.startsWith(MEDIA_IMAGES_DIR + "/")) return sendMediaError(res, 400)
    try {
      const body = await readFile(file)
      res.writeHead(200, { "content-type": type, "cache-control": "public, max-age=3600" })
      res.end(body)
      return 200
    } catch {
      return sendMediaError(res, 404)
    }
  }
  if (segs[0] === "objects" && segs[1] === "uploads" && segs.length >= 4) {
    const key = segs.slice(1).join("/")
    const obj = await ctx.storage.get(key)
    if (!obj || !obj.contentType.startsWith("image/")) return sendMediaError(res, 404)
    res.writeHead(200, { "content-type": obj.contentType, "cache-control": "private, max-age=3600" })
    res.end(Buffer.from(obj.body))
    return 200
  }
  return sendMediaError(res, 404)
}
function sendMediaError(res: ServerResponse, status: number): number {
  send(res, status, { error: { code: status === 404 ? "NOT_FOUND" : "VALIDATION_FAILED", message: status === 404 ? "파일을 찾을 수 없어요." : "잘못된 파일 경로예요." } })
  return status
}

const server = createServer(async (req, res) => {
  const started = Date.now()
  const url = new URL(req.url ?? "/", "http://localhost")
  const method = req.method ?? "GET"
  let status = 200
  applyCors(req, res)
  if (method === "OPTIONS") {
    // CORS 프리플라이트
    res.writeHead(204)
    res.end()
    return
  }
  try {
    if (url.pathname.startsWith("/media/")) {
      if (method !== "GET" && method !== "HEAD") {
        status = 405
        send(res, 405, { error: { code: "NOT_FOUND", message: "지원하지 않는 메서드예요." } })
        return
      }
      status = await serveMedia(url.pathname, res)
      return
    }
    const candidates = routes.filter((r) => r.pattern.test(url.pathname))
    const match = candidates.find((r) => r.method === method)
    if (!match) {
      status = candidates.length ? 405 : 404
      send(res, status, { error: { code: "NOT_FOUND", message: candidates.length ? "지원하지 않는 메서드예요." : "없는 경로예요." } })
      return
    }
    const m = match.pattern.exec(url.pathname)!
    const params: Record<string, string> = {}
    match.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])))
    const rawBody = method === "GET" ? "" : await readBody(req, match.maxBody)
    let body: unknown = null
    if (!match.raw && rawBody) {
      try {
        body = JSON.parse(rawBody)
      } catch {
        throw new OwndError("VALIDATION_FAILED", "요청 본문이 JSON 형식이 아니에요.")
      }
    }
    const headers: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v
    const r: Req = {
      method,
      path: url.pathname,
      query: url.searchParams,
      params,
      headers,
      rawBody,
      body,
      // firebase 모드: Bearer ID 토큰만(개발 헤더 무시). dev 모드: 기존 개발 헤더
      userId: () => (verifier ? auth.resolvePrincipal(ctx, verifier, headers.authorization, "USER") : accounts.assertUser(ctx, headers["x-ownd-user"])),
      operatorId: () => (verifier ? auth.resolvePrincipal(ctx, verifier, headers.authorization, "OPERATOR") : accounts.assertOperator(ctx, headers["x-ownd-operator"])),
      asUser: async () => ({ kind: "USER", userId: await r.userId() }),
      asOperator: async () => ({ kind: "OPERATOR", operatorId: await r.operatorId() }),
      q: (key) => url.searchParams.get(key) ?? undefined,
    }
    const out = (await match.handler(r)) as { __html?: string; __binary?: { body: Uint8Array; contentType: string } } | null
    if (out && typeof out === "object" && "__html" in out && out.__html) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(out.__html)
    } else if (out && typeof out === "object" && "__binary" in out && out.__binary) {
      res.writeHead(200, { "content-type": out.__binary.contentType })
      res.end(Buffer.from(out.__binary.body))
    } else {
      send(res, 200, out ?? {})
    }
  } catch (e) {
    const { status: st, error } = toApiError(e)
    status = st
    send(res, st, { error })
  } finally {
    if (!url.pathname.startsWith("/api/sync/version")) console.log(`${method} ${url.pathname} → ${status} (${Date.now() - started}ms)`)
  }
})

function checkoutHtml(info: DevPgCheckout): string {
  const amount = info.amount.amount.toLocaleString("ko-KR")
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>테스트 결제</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:40px auto;padding:0 16px;color:#111}.n{background:#fff4e5;border:1px solid #f5c26b;padding:12px;border-radius:12px;font-size:14px}
button{width:100%;padding:14px;margin-top:10px;border-radius:12px;border:0;font-size:15px;font-weight:700;cursor:pointer}.ok{background:#111;color:#fff}.no{background:#eee}</style></head>
<body><p class="n"><b>${info.notice}</b><br>개발용 테스트 PG 화면입니다. 실제 카드·계좌 정보는 입력받지 않아요.</p>
<h2>${amount}원</h2><p>예약 ${info.bookingId}<br>상태: ${info.status}</p>
${info.status === "READY" ? `<button class="ok" onclick="go('approve')">테스트 승인</button><button class="no" onclick="go('fail')">테스트 실패</button>` : ""}
<script>async function go(a){const r=await fetch(location.pathname+'/'+a,{method:'POST'});const j=await r.json();document.body.insertAdjacentHTML('beforeend','<pre>'+JSON.stringify(j,null,2)+'</pre>')}</script></body></html>`
}

// ── 주기 작업: 결제 대기 만료 정리, 원문 보존기간 만료 삭제 ─
export async function runRequestMaintenance() {
  await bookings.sweepExpiredHolds(ctx)
}
setInterval(() => {
  bookings.sweepExpiredHolds(ctx).catch((e) => console.error("hold sweep 실패", e))
}, 30_000).unref()
// 원문 만료 삭제는 영구 삭제다: 로컬 개발 저장소는 기본, 배포(S3)는 OWND_RAW_PURGE=enabled로 명시 허용했을 때만
if (config.rawPurgeEnabled) {
  setInterval(() => {
    ctx.storage.purgeExpired(ctx.clock.now().toISOString()).catch(() => undefined)
  }, 60 * 60_000).unref()
}

export const serverReady = new Promise<void>((resolve, reject) => {
  server.once("error", reject)
  server.listen(config.port, process.env.OWND_BIND_HOST ?? "127.0.0.1", () => {
    server.off("error", reject)
    console.log(`오운디 서버: http://localhost:${config.port}/api`)
    console.log(`  ${describeDotEnv(dotenv)}`)
    console.log(`  auth: ${config.authMode === "firebase" ? "firebase(ID 토큰 검증, 개발 로그인 꺼짐)" : "dev(개발용 계정 선택)"}`)
    for (const [k, v] of Object.entries(container.adapters)) console.log(`  ${k}: ${v}`)
    resolve()
  })
})
serverReady.catch((e) => { console.error("서버 시작 실패", e); process.exitCode = 1 })

function shutdown() {
  server.close()
  ctx.repo.close().finally(() => process.exit(0))
}
process.on("SIGINT", shutdown)
process.on("SIGTERM", shutdown)

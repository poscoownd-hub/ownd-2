// 두 앱이 공유하는 API 클라이언트 (브라우저 전용 의존성만 사용).
// 경로·본문은 contract/api.ts 주석의 라우트 표와 1:1.

import type {
  AddressLookupRes,
  BookingDetail,
  CreateInquiryReq,
  InquiryDetail,
  InquirySummary,
  NotificationListRes,
  RescheduleReq,
  ConversationRes,
  CreateBookingReq,
  CreateReviewReq,
  CreateReviewRes,
  AuthConfigRes,
  AuthSessionReq,
  ChangeImpactRes,
  DashboardRes,
  RegionSegmentsRes,
  DevLoginOperatorRes,
  DevLoginUserRes,
  DevPgCheckout,
  DevStatusRes,
  EventIn,
  OwnerPolicy,
  PolicyUpdateReq,
  EventsRes,
  ExecutionRes,
  HomeSearchReq,
  HomeSearchRes,
  PlaceRankingReq,
  PlaceRankingRes,
  FacilityDetailRes,
  FacilityInput,
  FacilitySummary,
  GenerateSlotsReq,
  OwnerSlotView,
  Paged,
  SetPriceReq,
  SlotListRes,
  SpaceInput,
  StartPaymentReq,
  StartPaymentRes,
  SyncVersionRes,
  TodayRes,
  TurnReq,
  TurnRes,
} from "../contract/api.ts"
import type { Facility, FacilityChangeLog, OperatorAccount, Review, ReviewDecision, SlotView, Space, User } from "../contract/entities.ts"
import type { ApiError } from "../contract/errors.ts"
import type { PricingUnit, UsageStatus } from "../contract/enums.ts"
import type { BookingChannelView, ExternalPlaceDetailRes, ListingKind, PlacesRes, PublicConfigRes } from "../contract/publicSports.ts"
import type { ChatMessageView, ChatSummary, CommunityCategory, CommunityCommentView, CommunityPostView, CommunityReaction, CommentView, ReactionCount, FeedRes, PublicProfileRes, PublicUser, UpdateProfileReq, UploadPhotoReq, UserProfile } from "../contract/social.ts"
import type { CreateSchoolReservationReq, SchoolReservation } from "../contract/schools.ts"
import type { CreateWorkoutLogReq, UpdateWorkoutLogReq, WorkoutLog } from "../contract/workoutLogs.ts"
import type { FacilitySummary as FacilitySummaryV2 } from "../contract/api.ts"

/** (D14) 인원 기준 시설 금액(서버 facilityAmountFor와 같은 규칙). 화면 총액 표시용 — 확정 금액은 서버가 다시 계산한다 */
export function partyAmount(price: { amount: number; currency: "KRW" }, unit: PricingUnit, partySize: number): { amount: number; currency: "KRW" } {
  return unit === "PER_PERSON" ? { amount: price.amount * partySize, currency: price.currency } : price
}

/** "/media/..." 같은 서버 상대 경로를 API 원점 기준 절대 URL로 (React Native에는 상대 경로가 없다) */
export function resolveMediaUrl(baseUrl: string, path: string | null | undefined): string | null {
  if (!path) return null
  if (/^https?:\/\//.test(path)) return path
  const origin = baseUrl.replace(/\/api\/?$/, "")
  return `${origin}${path.startsWith("/") ? "" : "/"}${path}`
}

/**
 * 앱의 API 주소 결정(두 앱 공용).
 * - 개발 빌드(__DEV__): EXPO_PUBLIC_API_URL이 있으면 그것. 없으면 Android 에뮬레이터는 호스트 루프백 별칭 10.0.2.2, 그 외 localhost.
 *   (실기기·adb reverse는 EXPO_PUBLIC_API_URL=http://localhost:<포트>/api 로 지정)
 * - 운영 빌드: 반드시 https 주소를 명시해야 한다. 없거나 http면 호출하지 않고 설정 오류를 보여준다.
 *   Mac 루프백 브리지(127.0.0.1:8787, AWS 호출 자격 사용)는 개발 전용이며 운영 앱의 경로가 아니다.
 * - 경로 없이 원점만 주면(https://<API 도메인>) 서버 경로 접두사 /api를 붙인다.
 * - 로컬 테스트 APK(내장 번들, __DEV__=false)만: allowLocalHttp(EXPO_PUBLIC_ALLOW_LOCAL_HTTP_API=1)이면 사설·루프백 주소의 http를 허용한다
 *   (10.0.2.2 에뮬레이터, localhost/127.x adb reverse, 192.168.x·10.x·172.16–31.x 같은 Wi-Fi). 공인 주소의 http는 그래도 거부.
 *   이 값은 tools/local/buildTestApk.ts만 넣는다. Android 쪽도 http 허용(usesCleartextTraffic)은 debug 매니페스트에만 있다 → release APK는 http 불가.
 */
export function isPrivateHttpHost(url: string): boolean {
  const m = /^http:\/\/([^/:\s]+)(:\d+)?(\/.*)?$/.exec(url)
  if (!m) return false
  const h = m[1]!.toLowerCase()
  if (h === "localhost" || h === "10.0.2.2") return true
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)?.slice(1).map(Number)
  if (!ip || ip.some((n) => n > 255)) return false
  const [a, b] = ip as [number, number]
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

export function resolveApiBaseUrl(o: { configured: string | undefined; platform: string; isDev: boolean; devPort?: number; allowLocalHttp?: boolean }): { url: string; error: string | null } {
  const configured = o.configured?.trim()
  if (configured) {
    if (!/^https?:\/\/[^\s/]+(\/.*)?$/.test(configured)) return { url: configured, error: "API 주소(EXPO_PUBLIC_API_URL) 형식이 올바르지 않아요." }
    if (!o.isDev && !configured.startsWith("https://") && !(o.allowLocalHttp && isPrivateHttpHost(configured)))
      return { url: configured, error: o.allowLocalHttp ? "테스트 빌드의 http API 주소는 로컬·사설 네트워크 주소만 쓸 수 있어요." : "운영 빌드는 HTTPS API 주소만 쓸 수 있어요." }
    const url = configured.replace(/\/+$/, "")
    return { url: /^https?:\/\/[^/]+$/.test(url) ? `${url}/api` : url, error: null }
  }
  if (!o.isDev) return { url: "", error: "운영 빌드에 API 주소(EXPO_PUBLIC_API_URL, https)가 설정되지 않았어요." }
  const port = o.devPort ?? 8787
  return { url: o.platform === "android" ? `http://10.0.2.2:${port}/api` : `http://localhost:${port}/api`, error: null }
}

/** 서버에 닿지 못했을 때(네트워크·서버 미기동·JSON이 아닌 응답) 보여줄 문구. 개발(로컬 서버)·운영(HTTPS) 공용 */
export const UNREACHABLE_MESSAGE = "서버에 연결할 수 없어요. 네트워크 상태를 확인한 뒤 다시 시도해주세요."

export class ApiClientError extends Error {
  readonly status: number
  readonly error: ApiError
  constructor(status: number, error: ApiError) {
    super(error.message)
    this.status = status
    this.error = error
  }
  /** 서버에 닿지 못함(로컬 서비스 미기동·네트워크) */
  get isNetwork(): boolean {
    return this.status === 0
  }
}

export interface ClientAuth {
  /** 개발용 로그인(OWND_AUTH=dev) */
  userId?: string
  operatorId?: string
  /** 실제 로그인(OWND_AUTH=firebase): Firebase ID 토큰 → Authorization: Bearer */
  idToken?: string
}

/** 사진·반응 확장 전 서버와 함께 실행돼도 화면에 전달하는 배열 계약은 유지한다. */
function communityPostView(post: CommunityPostView): CommunityPostView {
  return { ...post, photoUrls: Array.isArray(post.photoUrls) ? post.photoUrls : [], reactions: Array.isArray(post.reactions) ? post.reactions : [] }
}

export function createApiClient(opts: { baseUrl?: string; getAuth: () => ClientAuth | Promise<ClientAuth>; requestTimeoutMs?: number }) {
  const base = opts.baseUrl ?? "/api"

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const auth = await opts.getAuth()
    const headers: Record<string, string> = { "content-type": "application/json" }
    if (auth.idToken) headers.authorization = `Bearer ${auth.idToken}`
    else {
      if (auth.userId) headers["x-ownd-user"] = auth.userId
      if (auth.operatorId) headers["x-ownd-operator"] = auth.operatorId
    }
    let res: Response
    let text: string
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), opts.requestTimeoutMs ?? 50_000)
    try {
      res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: controller.signal })
      text = await res.text()
    } catch {
      if (controller.signal.aborted) {
        const reading = method === "GET" || method === "HEAD"
        throw new ApiClientError(504, {
          code: reading ? "SERVICE_UNAVAILABLE" : "REQUEST_OUTCOME_UNKNOWN",
          message: reading ? "서버 응답이 지연되고 있어요. 잠시 후 다시 조회해주세요." : "응답 시간이 초과되어 저장 결과를 확인하지 못했어요. 먼저 목록을 새로고침해 확인해주세요. 재시도할 때는 같은 요청 키를 사용해야 해요.",
        })
      }
      throw new ApiClientError(0, { code: "INTERNAL", message: UNREACHABLE_MESSAGE })
    } finally {
      clearTimeout(timer)
    }
    let json: any = null // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      // 서버 미기동 시 프록시가 JSON이 아닌 본문을 돌려줄 수 있다
      throw new ApiClientError(res.ok ? 500 : res.status, { code: "INTERNAL", message: UNREACHABLE_MESSAGE })
    }
    if (!res.ok) {
      throw new ApiClientError(res.status, json?.error ?? { code: "INTERNAL", message: `요청 실패 (${res.status})` })
    }
    return json as T
  }
  const qs = (params: Record<string, string | number | undefined | null>) => {
    const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "")
    return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)]))}` : ""
  }

  return {
    // 개발용 로그인
    devAccounts: () => call<{ users: User[]; operators: OperatorAccount[] }>("GET", "/dev/accounts"),
    devLoginUser: (userId: string) => call<DevLoginUserRes>("POST", "/dev/login/user", { userId }),
    devLoginOperator: (operatorId: string) => call<DevLoginOperatorRes>("POST", "/dev/login/operator", { operatorId }),
    // v5 실제 인증: 토큰은 getAuth().idToken으로 붙는다
    authConfig: () => call<AuthConfigRes>("GET", "/auth/config"),
    consumerSession: (req: AuthSessionReq = {}) => call<DevLoginUserRes>("POST", "/auth/consumer/session", req),
    ownerSession: (req: AuthSessionReq = {}) => call<DevLoginOperatorRes>("POST", "/auth/owner/session", req),
    syncVersion: () => call<SyncVersionRes>("GET", "/sync/version"),
    devStatus: () => call<DevStatusRes>("GET", "/dev/status"),
    devPgResendWebhook: (pgReference: string) => call<{ resent: boolean }>("POST", `/dev-pg/checkout/${pgReference}/resend-webhook`, {}),

    // 소비자: 시설
    listFacilities: (p: { sport?: string; region?: string; lat?: number; lng?: number } = {}) => call<Paged<FacilitySummary>>("GET", `/facilities${qs(p)}`),
    getFacility: (facilityId: string) => call<FacilityDetailRes>("GET", `/facilities/${facilityId}`),
    getSlots: (facilityId: string, date: string) => call<SlotListRes>("GET", `/facilities/${facilityId}/slots${qs({ date })}`),

    // 소비자: 검색
    createConversation: (sessionId: string) => call<ConversationRes>("POST", "/search/conversations", { sessionId }),
    getConversation: (conversationId: string) => call<ConversationRes>("GET", `/search/conversations/${conversationId}`),
    postTurn: (conversationId: string, req: TurnReq) => call<TurnRes>("POST", `/search/conversations/${conversationId}/turns`, req),
    getExecution: (executionId: string) => call<ExecutionRes>("GET", `/search/executions/${executionId}`),
    homeSearch: (req: HomeSearchReq) => call<HomeSearchRes>("POST", "/search/home", req),
    rankPlaces: (conversationId: string, req: PlaceRankingReq) => call<PlaceRankingRes>("POST", `/search/conversations/${conversationId}/place-ranking`, req),

    // 소비자: 이벤트
    sendEvents: (events: EventIn[]) => call<EventsRes>("POST", "/events", { events }),

    // 소비자: 예약·결제·리뷰
    createBooking: (req: CreateBookingReq) => call<BookingDetail>("POST", "/bookings", req),
    myBookings: () => call<{ items: BookingDetail[] }>("GET", "/me/bookings"),
    getBooking: (bookingId: string) => call<BookingDetail>("GET", `/bookings/${bookingId}`),
    startPayment: (bookingId: string, req: StartPaymentReq) => call<StartPaymentRes>("POST", `/bookings/${bookingId}/payments`, req),
    cancelBooking: (bookingId: string, reason: string, idempotencyKey: string) =>
      call<BookingDetail>("POST", `/bookings/${bookingId}/cancel`, { reason, idempotencyKey }),
    createReview: (bookingId: string, req: CreateReviewReq) => call<CreateReviewRes>("POST", `/bookings/${bookingId}/review`, req),
    /** (v6 D4) 확정 예약 일정 변경: 같은 시설·종목·금액의 빈 슬롯으로 */
    rescheduleBooking: (bookingId: string, req: RescheduleReq) => call<BookingDetail>("POST", `/bookings/${bookingId}/reschedule`, req),
    // (v6 D5) 시설 문의
    createInquiry: (req: CreateInquiryReq) => call<InquiryDetail>("POST", "/me/inquiries", req),
    myInquiries: () => call<{ items: InquirySummary[] }>("GET", "/me/inquiries"),
    getInquiry: (inquiryId: string) => call<InquiryDetail>("GET", `/me/inquiries/${inquiryId}`),
    sendInquiryMessage: (inquiryId: string, body: string, idempotencyKey: string) => call<InquiryDetail>("POST", `/me/inquiries/${inquiryId}/messages`, { body, idempotencyKey }),
    closeInquiry: (inquiryId: string) => call<InquiryDetail>("POST", `/me/inquiries/${inquiryId}/close`, {}),
    // (v9) 앱 알림
    notifications: () => call<NotificationListRes>("GET", "/me/notifications"),
    markNotificationsRead: (ids?: string[]) => call<{ unreadCount: number }>("POST", "/me/notifications/read", ids ? { ids } : {}),

    // v2 소셜 (contract/social.ts)
    feed: (tab: "recommended" | "following", cursor?: string | null) => call<FeedRes>("GET", `/feed${qs({ tab, cursor })}`),
    facilityReviews: (facilityId: string, cursor?: string | null) => call<FeedRes>("GET", `/facilities/${facilityId}/reviews${qs({ cursor })}`),
    userProfile: (userId: string) => call<PublicProfileRes>("GET", `/users/${userId}/profile`),
    userReviews: (userId: string, cursor?: string | null) => call<FeedRes>("GET", `/users/${userId}/reviews${qs({ cursor })}`),
    followers: (userId: string) => call<{ items: Array<PublicUser & { followedByMe: boolean }> }>("GET", `/users/${userId}/followers`),
    following: (userId: string) => call<{ items: Array<PublicUser & { followedByMe: boolean }> }>("GET", `/users/${userId}/following`),
    follow: (userId: string) => call<PublicProfileRes>("POST", `/users/${userId}/follow`, {}),
    unfollow: (userId: string) => call<PublicProfileRes>("DELETE", `/users/${userId}/follow`),
    myProfile: () => call<PublicProfileRes & { profile: UserProfile }>("GET", "/me/profile"),
    updateMyProfile: (req: UpdateProfileReq) => call<PublicProfileRes>("PATCH", "/me/profile", req),
    likeReview: (reviewId: string) => call<{ likeCount: number; likedByMe: boolean }>("POST", `/reviews/${reviewId}/like`, {}),
    unlikeReview: (reviewId: string) => call<{ likeCount: number; likedByMe: boolean }>("DELETE", `/reviews/${reviewId}/like`),
    comments: (reviewId: string) => call<{ items: CommentView[] }>("GET", `/reviews/${reviewId}/comments`),
    addComment: (reviewId: string, body: string) => call<CommentView>("POST", `/reviews/${reviewId}/comments`, { body }),
    deleteComment: (commentId: string) => call<{ ok: true }>("DELETE", `/comments/${commentId}`),
    savedFacilities: () => call<{ items: FacilitySummaryV2[] }>("GET", "/me/saved"),
    saveFacility: (facilityId: string) => call<{ saved: boolean }>("POST", `/facilities/${facilityId}/save`, {}),
    unsaveFacility: (facilityId: string) => call<{ saved: boolean }>("DELETE", `/facilities/${facilityId}/save`),
    uploadReviewPhoto: (req: UploadPhotoReq) => call<{ photoRef: string; url: string }>("POST", "/uploads/review-photo", req),
    // v11 community + direct text chat
    communityPosts: async (category?: CommunityCategory, cursor?: string | null) => {
      const res = await call<{ items: CommunityPostView[]; nextCursor: string | null }>("GET", `/community/posts${qs({ category, cursor })}`)
      return { ...res, items: res.items.map(communityPostView) }
    },
    myCommunityPosts: async (cursor?: string | null) => {
      const res = await call<{ items: CommunityPostView[]; nextCursor: string | null }>("GET", `/me/community-posts${qs({ cursor })}`)
      return { ...res, items: res.items.map(communityPostView) }
    },
    communityPost: async (postId: string) => communityPostView(await call<CommunityPostView>("GET", `/community/posts/${postId}`)),
    createCommunityPost: async (req: { category: CommunityCategory; title: string; body: string; photoRefs?: string[] }) => communityPostView(await call<CommunityPostView>("POST", "/community/posts", req)),
    updateCommunityPost: async (postId: string, req: { category: CommunityCategory; title: string; body: string }) => communityPostView(await call<CommunityPostView>("PATCH", `/community/posts/${postId}`, req)),
    deleteCommunityPost: (postId: string) => call<{ ok: true }>("DELETE", `/community/posts/${postId}`),
    reactToCommunityPost: (postId: string, emoji: CommunityReaction, on: boolean) => call<{ reactions: ReactionCount[] }>("POST", `/community/posts/${postId}/reactions`, { emoji, on }),
    uploadCommunityPhoto: (req: UploadPhotoReq) => call<{ photoRef: string; url: string }>("POST", "/uploads/community-photo", req),
    communityPostComments: (postId: string) => call<{ items: CommunityCommentView[] }>("GET", `/community/posts/${postId}/comments`),
    addCommunityPostComment: (postId: string, body: string) => call<CommunityCommentView>("POST", `/community/posts/${postId}/comments`, { body }),
    deleteCommunityPostComment: (postId: string, commentId: string) => call<{ ok: true }>("DELETE", `/community/posts/${postId}/comments/${commentId}`),
    searchChatUsers: (q: string) => call<{ items: PublicUser[] }>("GET", `/users/search${qs({ q })}`),
    myChats: () => call<{ items: ChatSummary[] }>("GET", "/me/chats"),
    startChat: (userId: string) => call<ChatSummary>("POST", "/chats", { userId }),
    chatMessages: (chatId: string) => call<{ items: ChatMessageView[] }>("GET", `/chats/${chatId}/messages`),
    sendChatMessage: (chatId: string, body: string) => call<ChatMessageView>("POST", `/chats/${chatId}/messages`, { body }),
    markChatRead: (chatId: string) => call<{ ok: true }>("POST", `/chats/${chatId}/read`, {}),
    createSchoolReservation: (req: CreateSchoolReservationReq) => call<SchoolReservation>("POST", "/school-reservations", req),
    workoutLogs: () => call<{ items: WorkoutLog[] }>("GET", "/me/workout-logs"),
    createWorkoutLog: (req: CreateWorkoutLogReq) => call<WorkoutLog>("POST", "/me/workout-logs", req),
    updateWorkoutLog: (logId: string, req: UpdateWorkoutLogReq) => call<WorkoutLog>("PATCH", `/me/workout-logs/${encodeURIComponent(logId)}`, req),
    deleteWorkoutLog: (logId: string) => call<{ ok: true }>("DELETE", `/me/workout-logs/${encodeURIComponent(logId)}`),
    mediaUrl: (path: string | null | undefined) => resolveMediaUrl(base, path),

    // v3 외부 스포츠 자원(로그인 불필요)
    places: (p: { sport?: string; region?: string; q?: string; kind?: ListingKind; lat?: number; lng?: number; radiusKm?: number; include?: string; limit?: number } = {}) =>
      call<PlacesRes>("GET", `/places${qs(p)}`),
    externalPlace: (listingId: string) => call<ExternalPlaceDetailRes>("GET", `/places/external/${listingId}`),
    nearbyParking: (lat: number, lng: number, radiusKm?: number) => call<{ items: ExternalPlaceDetailRes["nearbyParking"] }>("GET", `/parking/nearby${qs({ lat, lng, radiusKm })}`),
    bookingChannels: () => call<{ items: BookingChannelView[]; allowedHosts: string[] }>("GET", "/booking-channels"),
    publicConfig: () => call<PublicConfigRes>("GET", "/public/config"),

    // 개발용 테스트 PG (실제 PG 아님)
    devPgCheckout: (pgReference: string) => call<DevPgCheckout>("GET", `/dev-pg/checkout/${pgReference}`),
    devPgApprove: (pgReference: string) => call<{ redirect: string }>("POST", `/dev-pg/checkout/${pgReference}/approve`, {}),
    devPgFail: (pgReference: string) => call<{ redirect: string }>("POST", `/dev-pg/checkout/${pgReference}/fail`, {}),

    // 사장님
    owner: {
      facilities: () => call<{ items: Facility[] }>("GET", "/owner/facilities"),
      createFacility: (input: FacilityInput) => call<Facility>("POST", "/owner/facilities", input),
      updateFacility: (facilityId: string, patch: Partial<FacilityInput> & { reason?: string }) =>
        call<Facility>("PATCH", `/owner/facilities/${facilityId}`, patch),
      spaces: (facilityId: string) => call<{ items: Space[] }>("GET", `/owner/facilities/${facilityId}/spaces`),
      createSpace: (facilityId: string, input: SpaceInput) => call<Space>("POST", `/owner/facilities/${facilityId}/spaces`, input),
      updateSpace: (spaceId: string, patch: Partial<SpaceInput> & { reason?: string }) => call<Space>("PATCH", `/owner/spaces/${spaceId}`, patch),
      slots: (facilityId: string, p: { from: string; to: string; spaceId?: string }) =>
        call<{ items: OwnerSlotView[] }>("GET", `/owner/facilities/${facilityId}/slots${qs(p)}`),
      generateSlots: (spaceId: string, req: GenerateSlotsReq) =>
        call<{ created: SlotView[]; skipped: Array<{ startsAt: string; reason: string }> }>("POST", `/owner/spaces/${spaceId}/slots/generate`, req),
      blockSlot: (slotId: string, reason: string) => call<SlotView>("POST", `/owner/slots/${slotId}/block`, { reason }),
      unblockSlot: (slotId: string) => call<SlotView>("POST", `/owner/slots/${slotId}/unblock`, {}),
      setPrices: (req: SetPriceReq) => call<{ updated: SlotView[] }>("POST", "/owner/slots/prices", req),
      changeLog: (facilityId: string) => call<{ items: FacilityChangeLog[] }>("GET", `/owner/facilities/${facilityId}/change-log`),
      bookings: (facilityId: string, p: { from?: string; to?: string; status?: string; needsUsage?: boolean } = {}) =>
        call<{ items: BookingDetail[] }>("GET", `/owner/facilities/${facilityId}/bookings${qs({ from: p.from, to: p.to, status: p.status, needsUsage: p.needsUsage ? 1 : undefined })}`),
      cancelBooking: (bookingId: string, reason: string, idempotencyKey: string) =>
        call<BookingDetail>("POST", `/owner/bookings/${bookingId}/cancel`, { reason, idempotencyKey }),
      recordUsage: (bookingId: string, status: UsageStatus) => call<BookingDetail>("POST", `/owner/bookings/${bookingId}/usage`, { status }),
      /** (승인제) 신청 승인 → 확정. 같은 시간의 다른 신청은 서버가 마감한다 */
      approveBooking: (bookingId: string) => call<BookingDetail>("POST", `/owner/bookings/${bookingId}/approve`, {}),
      /** (승인제) 신청 거절. 사유(선택)는 이용자에게 보인다 */
      rejectBooking: (bookingId: string, reason: string | null) => call<BookingDetail>("POST", `/owner/bookings/${bookingId}/reject`, { reason }),
      rescheduleBooking: (bookingId: string, req: RescheduleReq) => call<BookingDetail>("POST", `/owner/bookings/${bookingId}/reschedule`, req),
      lookupAddress: (query: string) => call<AddressLookupRes>("GET", `/owner/geo/address${qs({ query })}`),
      inquiries: (facilityId: string, status?: string) => call<{ items: InquirySummary[]; openCount: number }>("GET", `/owner/facilities/${facilityId}/inquiries${qs({ status })}`),
      getInquiry: (inquiryId: string) => call<InquiryDetail>("GET", `/owner/inquiries/${inquiryId}`),
      replyInquiry: (inquiryId: string, body: string, idempotencyKey: string) => call<InquiryDetail>("POST", `/owner/inquiries/${inquiryId}/messages`, { body, idempotencyKey }),
      closeInquiry: (inquiryId: string) => call<InquiryDetail>("POST", `/owner/inquiries/${inquiryId}/close`, {}),
      // (v9) 앱 알림
      notifications: () => call<NotificationListRes>("GET", "/owner/notifications"),
      markNotificationsRead: (ids?: string[]) => call<{ unreadCount: number }>("POST", "/owner/notifications/read", ids ? { ids } : {}),
      reviews: (facilityId: string) =>
        call<{
          items: Array<{ review: Review; decisions: ReviewDecision[]; booking: BookingDetail["booking"]; /** v2: 리뷰 사진 "/media/..." */ photoUrls?: string[] }>
          aspectSummary: FacilityDetailRes["aspectSummary"]
          /** v2: PUBLISHED 리뷰 기준 평점·수(서버 계산), 최소 표본 */
          ratingAvg?: number | null
          reviewCount?: number
          minSample?: number
        }>("GET", `/owner/facilities/${facilityId}/reviews`),
      replyReview: (reviewId: string, body: string) => call<Review>("POST", `/owner/reviews/${reviewId}/reply`, { body }),
      recomputeMetrics: (facilityId: string, from: string, to: string) =>
        call<{ days: number }>("POST", `/owner/facilities/${facilityId}/metrics/recompute`, { from, to }),
      dashboard: (facilityId: string, p: { from: string; to: string; spaceId?: string }) =>
        call<DashboardRes>("GET", `/owner/facilities/${facilityId}/dashboard${qs(p)}`),
      externalMatches: (facilityId: string) =>
        call<{ items: Array<{ listingId: string; name: string; source: string; sourceLabel: string; address: string | null; mergeState: string; distanceKm: number | null }> }>("GET", `/owner/facilities/${facilityId}/external-matches`),
      today: (facilityId: string) => call<TodayRes>("GET", `/owner/facilities/${facilityId}/today`),
      regionSegments: (facilityId: string, p: { from: string; to: string }) => call<RegionSegmentsRes>("GET", `/owner/facilities/${facilityId}/region-segments${qs(p)}`),
      changeImpact: (facilityId: string, changeId: string, windowDays?: number) =>
        call<ChangeImpactRes>("GET", `/owner/facilities/${facilityId}/change-log/${changeId}/impact${qs(windowDays ? { windowDays: String(windowDays) } : {})}`),
      // (추가) 취소 정책·사장님 예약 상세
      policy: (facilityId: string) => call<OwnerPolicy>("GET", `/owner/facilities/${facilityId}/policy`),
      updatePolicy: (facilityId: string, req: PolicyUpdateReq) => call<OwnerPolicy>("PUT", `/owner/facilities/${facilityId}/policy`, req),
      booking: (bookingId: string) => call<BookingDetail>("GET", `/owner/bookings/${bookingId}`),
    },
  }
}
export type ApiClient = ReturnType<typeof createApiClient>

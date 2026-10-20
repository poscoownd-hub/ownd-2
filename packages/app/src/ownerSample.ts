// 기기 안의 명시적인 샘플 사례. 기존 사장님 응답 계약을 채우며 운영 DB/결제/판단기를 호출하지 않는다.
import type { ApiClient } from "@ownd/core/client"
import { DASHBOARD_METRIC_KEYS, SEGMENT_METRIC_KEYS, type BookingDetail, type ChangeImpactRes, type DashboardMetricKey, type DashboardRes, type Facility, type FacilityChangeLog, type InquiryDetail, type MetricValue, type Money, type OwnerPolicy, type OwnerSlotView, type RegionSegmentsRes, type ReviewDecision, type Space, type TodayRes, type AppNotification } from "@ownd/core/contract"

export const OWNER_SAMPLE_OPERATOR_ID = "opr_sample_preview"
export const OWNER_SAMPLE_FACILITY_ID = "fac_sample_preview"
export const OWNER_SAMPLE_NAME = "샘플 사장님"
const TZ = "Asia/Seoul"
const VERSION = "sample-records-v1"
const MIN_SAMPLE = 5
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const money = (amount: number): Money => ({ amount, currency: "KRW" })
const dateOf = (at: string | Date) => new Date(new Date(at).getTime() + 9 * 3600000).toISOString().slice(0, 10)
const addDays = (day: string, days: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + days * 86400000).toISOString().slice(0, 10)
const atHour = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+09:00`).toISOString()
const sum = <T>(rows: T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0)
const count = (value: number, note = "샘플 기록 집계"): MetricValue => ({ value, insufficient: false, note })
const ratio = (numerator: number, denominator: number, denominatorLabel: string): MetricValue => ({ numerator, denominator, denominatorLabel, value: denominator >= MIN_SAMPLE ? numerator / denominator : null, insufficient: denominator < MIN_SAMPLE, note: denominator < MIN_SAMPLE ? "샘플 표본 부족" : "샘플 기록 집계" })

type Owner = ApiClient["owner"]
type ReadMethods = "facilities" | "spaces" | "slots" | "bookings" | "booking" | "reviews" | "inquiries" | "getInquiry" | "notifications" | "markNotificationsRead" | "dashboard" | "today" | "regionSegments" | "changeImpact" | "changeLog" | "policy" | "externalMatches"
type Traffic = { day: string; spaceId: string; impressions: number; clicks: number; slotViews: number; starts: number; confirmed: number; label: string; facet: string; band: "MORNING" | "AFTERNOON" | "EVENING" }

export function createOwnerSampleData(now = new Date()) {
  const referenceAt = now.toISOString()
  const today = dateOf(now)
  const fid = OWNER_SAMPLE_FACILITY_ID
  const operator = OWNER_SAMPLE_OPERATOR_ID
  const createdAt = atHour(addDays(today, -60), 8)
  const meta = { createdAt, updatedAt: createdAt, createdBy: "sample:preview", schemaVersion: 1 }
  const policy: OwnerPolicy = { policyId: "pol_sample_preview", facilityId: fid, version: 1, rules: [{ hoursBeforeStart: 24, refundRate: 1 }, { hoursBeforeStart: 0, refundRate: 0 }], description: "샘플 취소 규정 · 24시간 전 전액 환불", createdAt, createdBy: operator }
  const facility: Facility = {
    ...meta, facilityId: fid, name: "샘플 · 송도 라켓클럽", ownership: "PRIVATE", status: "ACTIVE", timezone: TZ,
    address: "인천 연수구 · 가상 시설(실제 예약 불가)", regionCode: "INCHEON_YEONSU", regionLabel: "인천 연수구", location: { lat: 37.382, lng: 126.654 }, sports: ["TENNIS"],
    description: "기존 사장님 화면을 살펴보는 읽기 전용 샘플 사례입니다. 예약·후기·검색·결제 기록은 모두 가상이며 실제 시설·매출·결제·AI 판단이 아닙니다.",
    parkingInfo: "샘플 주차 안내 · 2시간 무료", amenities: ["PARKING", "SHOWER", "LOCKER", "LIGHTING"], imageKeys: [], externalBookingUrl: null, cancellationPolicyId: policy.policyId,
    operatingHours: { "0": { open: "08:00", close: "24:00" }, "1": { open: "08:00", close: "24:00" }, "2": { open: "08:00", close: "24:00" }, "3": { open: "08:00", close: "24:00" }, "4": { open: "08:00", close: "24:00" }, "5": { open: "08:00", close: "24:00" }, "6": { open: "08:00", close: "24:00" } },
  }
  const spaces: Space[] = ["실내 코트 A", "실내 코트 B"].map((name, index) => ({ ...meta, spaceId: `sp_sample_${index}`, facilityId: fid, name, sport: "TENNIS", capacity: 4, indoor: true, attributes: { surface: "하드코트", size_m2: 260 }, status: "ACTIVE" }))
  const bookings: BookingDetail[] = []
  const slots: OwnerSlotView[] = []
  const reviews: Awaited<ReturnType<Owner["reviews"]>>["items"] = []
  const traffic: Traffic[] = []
  const within = (at: string, from: string, to: string) => dateOf(at) >= from && dateOf(at) <= to
  const scoped = (facilityId: string, spaceId?: string) => {
    if (facilityId !== fid || (spaceId && !spaces.some((s) => s.spaceId === spaceId))) throw new Error("샘플 사례에 없는 시설 또는 공간이에요.")
  }
  const getBooking = (id: string) => {
    const b = bookings.find((x) => x.booking.bookingId === id)
    if (!b) throw new Error("샘플 사례에 없는 예약이에요.")
    return b
  }

  for (let offset = -49; offset <= 13; offset++) {
    const day = addDays(today, offset)
    for (const [si, space] of spaces.entries()) {
      for (let index = 0; index < 8; index++) {
        const seed = (offset + 50) * 19 + si * 7 + index * 3
        const startsAt = atHour(day, 8 + index * 2)
        const endsAt = new Date(new Date(startsAt).getTime() + 7200000).toISOString()
        const past = endsAt < referenceAt
        const future = startsAt > referenceAt
        const slotId = `slot_sample_${offset + 49}_${si}_${index}`
        const priceId = `price_${slotId}`
        const price = money(si === 0 ? 24000 : 30000)
        let detail: BookingDetail | null = null
        if (seed % 10 < (offset < -21 ? 5 : 8)) {
          const cancelled = seed % 17 === 0
          const pending = !cancelled && future && seed % 7 === 0
          const noShow = !cancelled && past && seed % 29 === 0
          const unconfirmed = !cancelled && past && seed % 13 === 0
          const completed = !cancelled && past && !noShow && !unconfirmed
          const status = cancelled ? "CANCELLED" : pending ? "REQUESTED" : completed ? "COMPLETED" : "CONFIRMED"
          const bookedAt = atHour(offset >= 0 ? addDays(today, -1 - seed % 7) : addDays(day, -2), 9 + seed % 8)
          const bmeta = { ...meta, createdAt: bookedAt, updatedAt: bookedAt }
          const bookingId = `bk_${slotId}`
          const refundedAt = new Date(new Date(bookedAt).getTime() + 6 * 3600000).toISOString()
          detail = {
            booking: { ...bmeta, bookingId, userId: `usr_sample_${seed % 38}`, facilityId: fid, spaceId: space.spaceId, slotId, sourceExecutionId: `exec_sample_${seed}`, sourceCandidateId: `candidate_sample_${seed}`, channel: "SEARCH", partySize: 2 + seed % 3, priceId, facilityAmount: price, platformFee: money(0), totalAmount: price, slotStartsAt: startsAt, slotEndsAt: endsAt, status, holdExpiresAt: null, cancellationPolicyId: policy.policyId, cancellationPolicyVersion: 1, idempotencyKey: bookingId, failureReason: null },
            facility, space, payments: pending ? [] : [{ ...bmeta, paymentId: `pay_${bookingId}`, bookingId, provider: "sample-no-charge", providerMode: "TEST", pgReference: null, requestedAmount: price, approvedAmount: price, refundedAmount: money(cancelled ? price.amount : 0), status: cancelled ? "REFUNDED" : "APPROVED", approvedAt: bookedAt, failureReason: null, idempotencyKey: `pay_${bookingId}` }],
            cancellations: cancelled ? [{ cancellationId: `cancel_${bookingId}`, bookingId, requestedBy: "USER", requesterId: `usr_sample_${seed % 38}`, reason: "샘플 · 개인 일정 변경", policyId: policy.policyId, policyVersion: 1, refundRate: 1, expectedRefund: price, status: "ACCEPTED", requestedAt: refundedAt, decidedAt: refundedAt }] : [],
            refunds: cancelled ? [{ refundId: `refund_${bookingId}`, paymentId: `pay_${bookingId}`, bookingId, cancellationId: `cancel_${bookingId}`, amount: price, status: "SUCCEEDED", pgReference: null, idempotencyKey: `refund_${bookingId}`, requestedAt: refundedAt, completedAt: refundedAt, failureReason: null }] : [],
            usage: past && !cancelled ? { usageId: `usage_${bookingId}`, bookingId, facilityId: fid, status: completed ? "COMPLETED" : noShow ? "NO_SHOW" : "UNCONFIRMED", evidence: "OPERATOR_CHECK", confirmedBy: operator, checkedInAt: completed ? startsAt : null, completedAt: completed ? endsAt : null, createdAt: endsAt } : null,
            review: null, displayStatus: cancelled ? "환불 완료" : pending ? "승인 대기" : completed ? "이용 완료" : noShow ? "노쇼" : "확정", cancelQuote: null,
            userDisplayName: ["김○○", "이○○", "박○○", "정○○"][seed % 4], pricing: { unit: "SLOT", unitAmount: price }, reschedule: { allowed: false, reason: "샘플 예시는 읽기 전용이에요.", deadline: null }, reschedules: [],
          }
          if (completed && seed % 3 === 0) {
            const text = ["실내라 날씨에 관계없이 연습하기 좋았어요. 코트도 깨끗했어요.", "주차와 탈의실이 편리해서 동호회 모임에 좋았어요.", "저녁 조명이 밝고 코트 상태가 좋아요. 다시 방문할게요.", "처음 방문했는데 이용 안내가 친절했어요."][seed % 4]!
            const reviewAt = new Date(new Date(endsAt).getTime() + 1800000).toISOString()
            detail.review = { ...bmeta, createdAt: reviewAt, updatedAt: reviewAt, reviewId: `review_${bookingId}`, bookingId, usageId: `usage_${bookingId}`, userId: detail.booking.userId, facilityId: fid, spaceId: space.spaceId, rating: seed % 11 === 0 ? 3 : seed % 4 === 0 ? 4 : 5, tags: ["깨끗해요", "주차가 편해요"], bodyRef: `sample/${bookingId}`, body: text, photoRefs: [], status: "PUBLISHED", reply: seed % 4 === 0 ? null : { body: "이용해 주셔서 감사합니다. 쾌적한 코트로 준비하겠습니다. (샘플 답변)", operatorId: operator, repliedAt: new Date(new Date(reviewAt).getTime() + 3600000).toISOString() } }
            const decisions: ReviewDecision[] = [{ reviewDecisionId: `decision_${bookingId}`, reviewId: detail.review.reviewId, facilityId: fid, aspect: "CLEANLINESS", stance: detail.review.rating === 3 ? "MIXED" : "POSITIVE", intensity: 0.8, confidence: 1, judgeModel: "sample-labeled-example", questionSchemaVersion: "sample-v1", isDevelopmentJudge: true, decidedAt: reviewAt, reviewState: "ACCEPTED" }]
            reviews.push({ review: detail.review, decisions, booking: detail.booking, photoUrls: [] })
          }
          bookings.push(detail)
        }
        const occupied = !!detail && ["CONFIRMED", "COMPLETED"].includes(detail.booking.status)
        const short = detail ? { bookingId: detail.booking.bookingId, status: detail.booking.status, partySize: detail.booking.partySize, totalAmount: detail.booking.totalAmount, userDisplayName: detail.userDisplayName!, paymentStatus: detail.payments[0]?.status ?? null, usageStatus: detail.usage?.status ?? null } : null
        slots.push({ ...meta, slotId, facilityId: fid, spaceId: space.spaceId, startsAt, endsAt, status: "OPEN", capacity: 4, blockReason: null, currentPrice: price, priceId, pricingUnit: "SLOT", availability: past ? "PAST" : occupied ? "BOOKED" : "AVAILABLE", remainingCapacity: past || occupied ? 0 : 4, occupiedPartySize: occupied ? detail!.booking.partySize : 0, spaceName: space.name, booking: occupied ? short : null, parties: occupied && short ? [short] : [], requests: detail?.booking.status === "REQUESTED" && short ? [short] : [] })
      }
      const source = bookings.filter((b) => b.booking.spaceId === space.spaceId && dateOf(b.booking.createdAt) === day)
      const impressions = 64 + (offset + 49) % 7 * 9 + si * 11
      traffic.push({ day, spaceId: space.spaceId, impressions, clicks: 30 + (offset + 49) % 6 * 3, slotViews: 20 + (offset + 49) % 5 * 2, starts: Math.max(14, source.length), confirmed: source.filter((b) => b.booking.status !== "REQUESTED").length, label: si === 0 ? "주차 가능한 코트" : "실내 테니스", facet: si === 0 ? "parking" : "indoor", band: ["MORNING", "AFTERNOON", "EVENING"][(offset + 49) % 3] as Traffic["band"] })
    }
  }
  // 검색 원천의 예약 연결은 모든 예약을 만든 뒤 계산한다(뒤 날짜의 예약이 이틀 전 생성되기 때문).
  for (const t of traffic) {
    const bs = bookings.filter((b) => b.booking.spaceId === t.spaceId && dateOf(b.booking.createdAt) === t.day)
    t.confirmed = bs.filter((b) => b.booking.status !== "REQUESTED").length
    t.starts = Math.max(14, bs.length)
  }
  bookings.sort((a, b) => b.booking.slotStartsAt.localeCompare(a.booking.slotStartsAt))
  const firstBookingAt = new Map<string, string>()
  for (const { booking } of bookings) {
    if (["REQUESTED", "CANCELLED"].includes(booking.status)) continue
    const previous = firstBookingAt.get(booking.userId)
    if (!previous || booking.createdAt < previous) firstBookingAt.set(booking.userId, booking.createdAt)
  }
  reviews.sort((a, b) => b.review.createdAt.localeCompare(a.review.createdAt))
  const change: FacilityChangeLog = { changeId: "chg_sample_lighting", facilityId: fid, targetType: "FACILITY", targetId: fid, changeType: "UPDATE", before: { amenities: ["PARKING", "SHOWER"] }, after: { amenities: facility.amenities }, reason: "샘플 · 저녁 코트 조명 개선 및 운영 안내 보강", actorType: "OPERATOR", actorId: operator, changedAt: atHour(addDays(today, -21), 8) }
  const inquiries: InquiryDetail[] = ["라켓 대여가 가능한가요?", "주차 시간은 어떻게 되나요?", "동호회 정기 대관을 문의드립니다."].map((subject, i) => {
    const at = atHour(addDays(today, -i), 9)
    const id = `inq_sample_${i}`
    const user = `usr_sample_inquiry_${i}`
    const messages: InquiryDetail["messages"] = [{ messageId: `msg_${id}`, inquiryId: id, authorType: "USER", authorId: user, body: ["처음 방문하는데 라켓을 빌릴 수 있나요?", "저녁 2시간 예약 시 주차 등록 방법이 궁금해요.", "매주 수요일 저녁에 두 코트를 이용하고 싶습니다."][i]!, createdAt: at }]
    if (i === 1) messages.push({ messageId: `reply_${id}`, inquiryId: id, authorType: "OPERATOR", authorId: operator, body: "데스크에 차량 번호를 알려주시면 2시간 무료 등록해 드립니다. (샘플)", createdAt: at })
    return { inquiry: { inquiryId: id, facilityId: fid, userId: user, bookingId: null, subject, status: i === 1 ? "ANSWERED" : "OPEN", lastMessageAt: at, closedAt: null, closedBy: null, idempotencyKey: id, createdAt: at, updatedAt: at }, facility, userDisplayName: ["김○○", "이○○", "박○○"][i]!, lastMessage: messages[messages.length - 1]!, messageCount: messages.length, messages, booking: null }
  })
  const pending = bookings.filter((b) => b.booking.status === "REQUESTED")
  const notifications: AppNotification[] = [...pending.slice(0, 2).map((b, i): AppNotification => ({ notificationId: `not_sample_booking_${i}`, recipientType: "OPERATOR", recipientId: operator, kind: "BOOKING_REQUESTED", title: "샘플 · 새 예약 신청", body: `${b.space.name} 예약 신청을 확인해 보세요.`, facilityId: fid, bookingId: b.booking.bookingId, inquiryId: null, createdAt: b.booking.createdAt, readAt: null })), { notificationId: "not_sample_inquiry", recipientType: "OPERATOR", recipientId: operator, kind: "INQUIRY_MESSAGE", title: "샘플 · 새 시설 문의", body: inquiries[0]!.inquiry.subject, facilityId: fid, bookingId: null, inquiryId: inquiries[0]!.inquiry.inquiryId, createdAt: inquiries[0]!.inquiry.createdAt, readAt: null } satisfies AppNotification].sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  function metrics(from: string, to: string, spaceId?: string): Record<DashboardMetricKey, MetricValue> {
    const scope = (b: BookingDetail) => !spaceId || b.booking.spaceId === spaceId
    const bs = bookings.filter((b) => scope(b) && within(b.booking.createdAt, from, to))
    const used = bookings.filter((b) => scope(b) && within(b.booking.slotStartsAt, from, to))
    const trafficRows = traffic.filter((t) => (!spaceId || t.spaceId === spaceId) && t.day >= from && t.day <= to)
    const ss = slots.filter((s) => (!spaceId || s.spaceId === spaceId) && within(s.startsAt, from, to))
    const paid = bookings.filter(scope).flatMap((b) => b.payments).filter((p) => p.approvedAt && within(p.approvedAt, from, to))
    const refunds = bookings.filter(scope).flatMap((b) => b.refunds).filter((r) => r.completedAt && within(r.completedAt, from, to))
    const cancelled = bookings.filter((b) => scope(b) && b.cancellations.some((c) => within(c.requestedAt, from, to)))
    const rs = reviews.filter((r) => (!spaceId || r.review.spaceId === spaceId) && within(r.review.createdAt, from, to))
    const impressions = sum(trafficRows, (t) => t.impressions), clicks = sum(trafficRows, (t) => t.clicks), slotViews = sum(trafficRows, (t) => t.slotViews)
    const confirmed = bs.filter((b) => b.booking.status !== "REQUESTED")
    const occupied = used.filter((b) => ["CONFIRMED", "COMPLETED"].includes(b.booking.status))
    const totals = Object.fromEntries(DASHBOARD_METRIC_KEYS.map((key) => [key, count(0)])) as Record<DashboardMetricKey, MetricValue>
    Object.assign(totals, {
      impressions: count(impressions), clicks: count(clicks), slotViews: count(slotViews), bookingStarts: count(sum(trafficRows, (t) => t.starts)), ctr: ratio(clicks, impressions, "샘플 노출"), slotViewRate: ratio(slotViews, impressions, "샘플 노출"), bookingConversion: ratio(confirmed.length, impressions, "샘플 노출"),
      confirmedBookings: count(confirmed.length), paymentConversion: ratio(paid.length, bs.length, "샘플 생성 예약"), grossRevenue: count(sum(paid, (p) => p.approvedAmount?.amount ?? 0), "샘플 결제 기록 · 실제 과금 없음"), refunds: count(sum(refunds, (r) => r.amount.amount)), netRevenue: count(sum(paid, (p) => p.approvedAmount?.amount ?? 0) - sum(refunds, (r) => r.amount.amount), "샘플 결제 − 샘플 환불"),
      cancellations: count(cancelled.length), cancellationRate: ratio(cancelled.length, confirmed.length, "샘플 확정 예약"), occupancy: ratio(occupied.length * 120, ss.length * 120, "샘플 판매 가능 슬롯 시간(분)"), sellableSlots: count(ss.length), completedUsages: count(used.filter((b) => b.usage?.status === "COMPLETED").length), noShows: count(used.filter((b) => b.usage?.status === "NO_SHOW").length), reviews: count(rs.length), ratingAvg: ratio(sum(rs, (r) => r.review.rating), rs.length, "샘플 후기"),
      repeatBookingRate: ratio(confirmed.filter((b) => (firstBookingAt.get(b.booking.userId) ?? b.booking.createdAt) < b.booking.createdAt).length, confirmed.length, "샘플 확정 예약"),
    })
    return totals
  }
  function dashboard(facilityId: string, p: { from: string; to: string; spaceId?: string }): DashboardRes {
    scoped(facilityId, p.spaceId)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.from) || !/^\d{4}-\d{2}-\d{2}$/.test(p.to) || p.from > p.to || (new Date(p.to).getTime() - new Date(p.from).getTime()) / 86400000 > 90) throw new Error("샘플 조회 기간을 확인해주세요.")
    const rows = traffic.filter((t) => (!p.spaceId || t.spaceId === p.spaceId) && t.day >= p.from && t.day <= p.to)
    const days: string[] = []
    for (let day = p.from; day <= p.to; day = addDays(day, 1)) days.push(day)
    return { facilityId: fid, period: { from: p.from, to: p.to, timezone: TZ }, aggregatedAt: referenceAt, aggregationVersion: VERSION, totals: metrics(p.from, p.to, p.spaceId), daily: days.map((day) => ({ facilityId: fid, localDate: day, dimensionKey: p.spaceId ? `space:${p.spaceId}` : "ALL", metrics: metrics(day, day, p.spaceId), aggregationVersion: VERSION, aggregatedAt: referenceAt })),
      exposedDemand: spaces.map((s, index) => { const group = rows.filter((t) => t.spaceId === s.spaceId); return { dimension: "FACILITY", facet: index === 0 ? "parking" : "indoor", label: index === 0 ? "주차 가능한 코트" : "실내 테니스", executions: sum(group, (t) => t.impressions), clicks: sum(group, (t) => t.clicks), bookings: sum(group, (t) => t.confirmed) } }),
      occupancyGrid: [], recentChanges: [change], regionDemand: { regionCode: facility.regionCode, regionLabel: facility.regionLabel, executions: sum(rows, (t) => t.impressions) + rows.length * 12, zeroResultExecutions: rows.length * 5, exposedExecutions: sum(rows, (t) => t.impressions), note: "가상의 지역 검색·공급 기록을 집계한 샘플입니다." } }
  }
  const owner: Pick<Owner, ReadMethods> = {
    facilities: async () => clone({ items: [facility] }),
    spaces: async (facilityId) => { scoped(facilityId); return clone({ items: spaces }) },
    slots: async (facilityId, p) => { scoped(facilityId, p.spaceId); return clone({ items: slots.filter((s) => (!p.spaceId || s.spaceId === p.spaceId) && within(s.startsAt, p.from, p.to)) }) },
    bookings: async (facilityId, p = {}) => { scoped(facilityId); return clone({ items: bookings.filter((b) => (!p.from || dateOf(b.booking.slotStartsAt) >= p.from) && (!p.to || dateOf(b.booking.slotStartsAt) <= p.to) && (!p.status || p.status.split(",").includes(b.booking.status)) && (!p.needsUsage || (b.booking.status === "CONFIRMED" && b.booking.slotStartsAt < referenceAt && (!b.usage || b.usage.status === "UNCONFIRMED" || b.usage.status === "CHECKED_IN")))) }) },
    booking: async (id) => clone(getBooking(id)),
    reviews: async (facilityId) => { scoped(facilityId); return clone({ items: reviews, reviewCount: reviews.length, ratingAvg: sum(reviews, (r) => r.review.rating) / reviews.length, minSample: MIN_SAMPLE, aspectSummary: [{ aspect: "CLEANLINESS", positive: reviews.filter((r) => r.decisions[0]?.stance === "POSITIVE").length, negative: 0, mixed: reviews.filter((r) => r.decisions[0]?.stance === "MIXED").length, sample: reviews.length, isDevelopmentJudge: true, insufficient: reviews.length < MIN_SAMPLE }] }) },
    inquiries: async (facilityId, status) => { scoped(facilityId); return clone({ items: inquiries.filter((i) => !status || status.split(",").includes(i.inquiry.status)), openCount: inquiries.filter((i) => i.inquiry.status === "OPEN").length }) },
    getInquiry: async (id) => { const item = inquiries.find((i) => i.inquiry.inquiryId === id); if (!item) throw new Error("샘플 사례에 없는 문의예요."); return clone(item) },
    notifications: async () => clone({ items: notifications, unreadCount: notifications.filter((n) => !n.readAt).length }),
    markNotificationsRead: async (ids) => { for (const n of notifications) if (!ids || ids.includes(n.notificationId)) n.readAt = referenceAt; return { unreadCount: notifications.filter((n) => !n.readAt).length } },
    dashboard: async (facilityId, p) => clone(dashboard(facilityId, p)),
    today: async (facilityId): Promise<TodayRes> => { scoped(facilityId); const used = bookings.filter((b) => dateOf(b.booking.slotStartsAt) === today); const d = dashboard(fid, { from: today, to: today }); return clone({ localDate: today, bookingsToday: count(used.filter((b) => ["CONFIRMED", "COMPLETED"].includes(b.booking.status)).length), netRevenueToday: count(sum(used, (b) => sum(b.payments, (p) => (p.approvedAmount?.amount ?? 0) - p.refundedAmount.amount)), "샘플 · 이용일 기준"), occupancyToday: d.totals.occupancy, openSlotsLeft: count(slots.filter((s) => dateOf(s.startsAt) === today && s.availability === "AVAILABLE").length), pendingPayments: 0, pendingRequests: pending.length, unansweredReviews: reviews.filter((r) => !r.review.reply).length, unpricedOpenSlots: 0, upcoming: bookings.filter((b) => b.booking.slotStartsAt >= referenceAt && b.booking.status === "CONFIRMED").sort((a, b) => a.booking.slotStartsAt.localeCompare(b.booking.slotStartsAt)).slice(0, 5), usageToConfirm: bookings.filter((b) => b.booking.status === "CONFIRMED" && b.booking.slotStartsAt < referenceAt && b.usage?.status === "UNCONFIRMED").length }) },
    changeLog: async (facilityId) => { scoped(facilityId); return clone({ items: [change] }) },
    policy: async (facilityId) => { scoped(facilityId); return clone(policy) },
    externalMatches: async (facilityId) => { scoped(facilityId); return { items: [] } },
    regionSegments: async (facilityId, p): Promise<RegionSegmentsRes> => {
      scoped(facilityId)
      const rows = traffic.filter((t) => t.day >= p.from && t.day <= p.to)
      return { regionCode: facility.regionCode, regionLabel: facility.regionLabel, period: { ...p, timezone: TZ }, aggregatedAt: referenceAt, aggregationVersion: VERSION, note: "가상 검색·공급 원천으로 계산한 샘플", segments: (["MORNING", "AFTERNOON", "EVENING"] as const).map((timeBand) => {
        const group = rows.filter((t) => t.band === timeBand), executions = sum(group, (t) => t.impressions), booked = sum(group, (t) => t.confirmed)
        const metrics = Object.fromEntries(SEGMENT_METRIC_KEYS.map((k) => [k, count(0)])) as RegionSegmentsRes["segments"][number]["metrics"]
        Object.assign(metrics, { executions: count(executions), zeroResultExecutions: count(group.length * 5), zeroResultRate: ratio(group.length * 5, executions, "샘플 검색"), avgFacilitiesAfterFilter: ratio(group.length * 3, group.length, "샘플 공급 스냅샷"), avgAvailableSlotsAfterFilter: ratio(group.length * 12, group.length, "샘플 공급 스냅샷"), exposedExecutions: count(executions), bookedExecutions: count(booked), bookingConversion: ratio(booked, executions, "샘플 검색"), conversations: count(executions), revisedConversations: count(group.length * 7), revisionRate: ratio(group.length * 7, executions, "샘플 대화"), abandonedConversations: count(executions - booked), abandonRate: ratio(executions - booked, executions, "샘플 대화") })
        return { sport: "TENNIS", timeBand, metrics }
      }) }
    },
    changeImpact: async (facilityId, changeId, windowDays = 14): Promise<ChangeImpactRes> => {
      scoped(facilityId); if (changeId !== change.changeId || !Number.isInteger(windowDays) || windowDays < 1 || windowDays > 28) throw new Error("샘플 변경 이력 또는 기간을 확인해주세요.")
      const day = dateOf(change.changedAt), from = addDays(day, -windowDays), beforeTo = addDays(day, -1), afterFrom = addDays(day, 1), to = addDays(day, windowDays)
      return { change: { ...change, localDate: day }, scope: { dimensionKey: "ALL", spaceId: null, localHour: null, timezone: TZ }, windowDays, before: { from, to: beforeTo, totals: metrics(from, beforeTo), sameHourOccupancy: null }, after: { from: afterFrom, to, complete: to < today, totals: metrics(afterFrom, to), sameHourOccupancy: null }, comparable: to < today, caveats: ["가상 데이터의 전후 비교 예시이며 실제 개선 효과나 인과관계를 뜻하지 않아요."], aggregatedAt: referenceAt }
    },
  }
  return { owner, referenceAt, today, minSample: MIN_SAMPLE }
}

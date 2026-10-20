// (v9) 앱 알림: 받은 알림함. 예약·문의 상태가 바뀌는 트랜잭션 안에서 알림 행을 같이 만든다(상태 변경과 알림이 함께 커밋/롤백).
// - 소비자: 승인·거절(자동 마감 포함)·만료·사장님 취소·문의 답변
// - 사장님: 새 예약 신청·이용자 취소·새 문의/문의 메시지 (그 시설에 멤버십이 있는 모든 사업자)
// - 두 앱은 /api/sync/version 폴링으로 변경을 알고 알림함을 다시 읽는다. 앱이 켜져 있으면 기기 알림으로도 띄운다.
//   앱이 꺼져 있을 때의 원격 푸시(FCM)는 아직 연결하지 않았다 — 연결하면 이 행을 보내는 쪽만 추가하면 된다.
import type { NotificationListRes } from "../contract/api.ts"
import type { AppNotification, Booking, FacilityInquiry } from "../contract/entities.ts"
import type { NotificationKind, NotificationRecipient } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { WEEKDAY_LABELS, toLocalParts } from "../domain/time.ts"
import type { Store } from "../ports/repository.ts"
import { type Ctx, type Viewer, maskName } from "./context.ts"


const LIST_LIMIT = 100
const MAX_READ_IDS = 200

type Draft = { kind: NotificationKind; title: string; body: string; facilityId?: string | null; bookingId?: string | null; inquiryId?: string | null }

function row(recipientType: NotificationRecipient, recipientId: string, d: Draft, at: string): AppNotification {
  return {
    notificationId: newId("notification"),
    recipientType,
    recipientId,
    kind: d.kind,
    title: d.title,
    body: d.body.length > 300 ? `${d.body.slice(0, 299)}…` : d.body,
    facilityId: d.facilityId ?? null,
    bookingId: d.bookingId ?? null,
    inquiryId: d.inquiryId ?? null,
    createdAt: at,
    readAt: null,
  }
}

export async function notifyUser(s: Store, userId: string, d: Draft, at: string): Promise<void> {
  await s.insert("notifications", row("USER", userId, d, at))
}

/** 시설에 멤버십이 있는 모든 사업자에게 */
export async function notifyFacilityOperators(s: Store, facilityId: string, d: Draft, at: string): Promise<void> {
  for (const m of await s.find("memberships", { facilityId })) await s.insert("notifications", row("OPERATOR", m.operatorId, { facilityId, ...d }, at))
}

/** "10월 18일(토) 19:00" — 시설 시간대 기준 */
export function whenLabel(startsAt: string, tz: string): string {
  const p = toLocalParts(startsAt, tz)
  const [, m, d] = p.date.split("-")
  return `${Number(m)}월 ${Number(d)}일(${WEEKDAY_LABELS[p.weekday]}) ${p.time}`
}

async function bookingContext(s: Store, b: Booking): Promise<{ facility: string; when: string }> {
  const f = await s.get("facilities", { facilityId: b.facilityId })
  return { facility: f?.name ?? "시설", when: whenLabel(b.slotStartsAt, f?.timezone ?? "Asia/Seoul") }
}

/** 예약 상태 변경 알림. reason은 거절·취소 사유(이용자에게 보임) */
export async function notifyBooking(
  s: Store,
  b: Booking,
  event: "REQUESTED" | "APPROVED" | "REJECTED" | "EXPIRED" | "CANCELLED_BY_USER" | "CANCELLED_BY_OPERATOR",
  at: string,
  reason?: string | null,
): Promise<void> {
  const { facility, when } = await bookingContext(s, b)
  const base = { facilityId: b.facilityId, bookingId: b.bookingId }
  const tail = reason ? ` · ${reason}` : ""
  switch (event) {
    case "REQUESTED": {
      const u = await s.get("users", { userId: b.userId })
      return notifyFacilityOperators(s, b.facilityId, { ...base, kind: "BOOKING_REQUESTED", title: "새 예약 신청", body: `${maskName(u?.displayName ?? "")} · ${when} · ${b.partySize}명 — 승인을 기다리고 있어요.` }, at)
    }
    case "CANCELLED_BY_USER": {
      const u = await s.get("users", { userId: b.userId })
      return notifyFacilityOperators(s, b.facilityId, { ...base, kind: "BOOKING_CANCELLED", title: "이용자가 예약을 취소했어요", body: `${maskName(u?.displayName ?? "")} · ${when} · ${b.partySize}명` }, at)
    }
    case "APPROVED":
      return notifyUser(s, b.userId, { ...base, kind: "BOOKING_APPROVED", title: "예약이 확정됐어요", body: `${facility} · ${when}` }, at)
    case "REJECTED":
      return notifyUser(s, b.userId, { ...base, kind: "BOOKING_REJECTED", title: "예약 신청이 승인되지 않았어요", body: `${facility} · ${when}${tail}` }, at)
    case "EXPIRED":
      return notifyUser(s, b.userId, { ...base, kind: "BOOKING_EXPIRED", title: "예약 신청이 만료됐어요", body: `${facility} · ${when} · 사장님 승인 시간이 지났어요.` }, at)
    case "CANCELLED_BY_OPERATOR":
      return notifyUser(s, b.userId, { ...base, kind: "BOOKING_CANCELLED", title: "사장님이 예약을 취소했어요", body: `${facility} · ${when}${tail}` }, at)
  }
}

/** 문의 메시지 알림: 이용자가 쓰면 사업자에게, 사업자가 쓰면 이용자에게 */
export async function notifyInquiry(s: Store, q: FacilityInquiry, author: "USER" | "OPERATOR", first: boolean, at: string): Promise<void> {
  const f = await s.get("facilities", { facilityId: q.facilityId })
  const base = { facilityId: q.facilityId, inquiryId: q.inquiryId, bookingId: q.bookingId }
  if (author === "USER") return notifyFacilityOperators(s, q.facilityId, { ...base, kind: "INQUIRY_MESSAGE", title: first ? "새 문의가 왔어요" : "문의에 새 메시지가 왔어요", body: q.subject }, at)
  return notifyUser(s, q.userId, { ...base, kind: "INQUIRY_MESSAGE", title: "문의에 답변이 왔어요", body: `${f?.name ?? "시설"} · ${q.subject}` }, at)
}

function recipientOf(v: Viewer): { recipientType: NotificationRecipient; recipientId: string } {
  return v.kind === "USER" ? { recipientType: "USER", recipientId: v.userId } : { recipientType: "OPERATOR", recipientId: v.operatorId }
}

export async function listNotifications(ctx: Ctx, viewer: Viewer): Promise<NotificationListRes> {
  const who = recipientOf(viewer)
  return ctx.repo.read(async (s) => ({
    items: await s.find("notifications", who, { orderBy: [["createdAt", "desc"]], limit: LIST_LIMIT }),
    unreadCount: await s.count("notifications", { ...who, readAt: null }),
  }))
}

/** 읽음 표시. ids가 없으면 전부. 다른 사람 알림 ID는 조건에서 걸러져 바뀌지 않는다 */
export async function markNotificationsRead(ctx: Ctx, viewer: Viewer, input: { ids?: unknown }): Promise<{ unreadCount: number }> {
  const who = recipientOf(viewer)
  let ids: string[] | null = null
  if (input.ids !== undefined && input.ids !== null) {
    if (!Array.isArray(input.ids) || input.ids.some((x) => typeof x !== "string")) throw new OwndError("VALIDATION_FAILED", "ids는 알림 ID 배열이어야 해요.")
    if (input.ids.length > MAX_READ_IDS) throw new OwndError("VALIDATION_FAILED", `한 번에 ${MAX_READ_IDS}개까지 읽음 표시할 수 있어요.`)
    ids = input.ids as string[]
  }
  const at = ctx.clock.now().toISOString()
  return ctx.repo.tx(async (s) => {
    if (!ids || ids.length) await s.update("notifications", { ...who, readAt: null, ...(ids ? { notificationId: { in: ids } } : {}) }, { readAt: at })
    return { unreadCount: await s.count("notifications", { ...who, readAt: null }) }
  })
}

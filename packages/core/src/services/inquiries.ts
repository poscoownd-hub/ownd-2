// (v6 D5) 시설 문의: 이용자 ↔ 시설 스레드.
// - 이용자는 활성 시설에 문의를 열고(예약을 붙이면 본인·같은 시설 예약만), 사업자는 멤버십이 있는 시설의 문의만 읽고 답한다.
// - 사업자 화면의 이용자 이름은 마스킹. 문의 본문은 이용자가 그 시설에 직접 보낸 내용이라 그대로 보인다.
// - 새 문의·메시지는 받은 알림함(services/notifications.ts)에 쌓인다. 두 앱은 /api/sync/version 폴링으로 새 메시지를 본다. 원격 푸시(FCM)는 미연결.
// - 메시지는 삭제하지 않는다(문의 기록 보존). 닫힌 문의에는 메시지를 더 쓸 수 없고, 이용자는 새 문의를 연다.

import type { CreateInquiryReq, InquiryDetail, InquirySummary } from "../contract/api.ts"
import type { FacilityInquiry, InquiryMessage } from "../contract/entities.ts"
import { INQUIRY_STATUS, type InquiryStatus } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import type { Store } from "../ports/repository.ts"
import { ConstraintViolationError } from "../ports/repository.ts"
import { notifyInquiry } from "./notifications.ts"
import { type Ctx, type Viewer, assertMembership, findIdempotent, isUniqueViolation, maskName, mustGet, requestHash, requireString } from "./context.ts"

const MAX_BODY = 1000
const MAX_SUBJECT = 60
/** 한 이용자가 동시에 열어둘 수 있는 문의 수(스팸 방지 상한). 닫거나 답변을 받으면 줄지 않으므로 OPEN만 센다 */
const MAX_OPEN_PER_USER = 20

function body(v: unknown): string {
  const t = requireString(v, "문의 내용", { max: MAX_BODY }).trim()
  if (!t) throw new OwndError("VALIDATION_FAILED", "문의 내용을 입력해주세요.")
  return t
}

async function summaries(s: Store, rows: FacilityInquiry[], viewer: Viewer): Promise<InquirySummary[]> {
  if (!rows.length) return []
  const ids = rows.map((r) => r.inquiryId)
  const facilities = new Map((await s.find("facilities", { facilityId: { in: [...new Set(rows.map((r) => r.facilityId))] } })).map((f) => [f.facilityId, f]))
  const users = new Map((await s.find("users", { userId: { in: [...new Set(rows.map((r) => r.userId))] } })).map((u) => [u.userId, u]))
  const messages = await s.find("inquiryMessages", { inquiryId: { in: ids } }, { orderBy: [["createdAt", "asc"]] })
  return rows.map((inquiry) => {
    const mine = messages.filter((m) => m.inquiryId === inquiry.inquiryId)
    const last = mine[mine.length - 1] ?? null
    const f = facilities.get(inquiry.facilityId)
    const name = users.get(inquiry.userId)?.displayName ?? ""
    return {
      inquiry,
      facility: { facilityId: inquiry.facilityId, name: f?.name ?? "" },
      userDisplayName: viewer.kind === "OPERATOR" ? maskName(name) : name,
      lastMessage: last ? { authorType: last.authorType, body: last.body, createdAt: last.createdAt } : null,
      messageCount: mine.length,
    }
  })
}

async function detail(s: Store, inquiry: FacilityInquiry, viewer: Viewer): Promise<InquiryDetail> {
  const [sum] = await summaries(s, [inquiry], viewer)
  const messages = await s.find("inquiryMessages", { inquiryId: inquiry.inquiryId }, { orderBy: [["createdAt", "asc"]] })
  const b = inquiry.bookingId ? await s.get("bookings", { bookingId: inquiry.bookingId }) : null
  return { ...sum!, messages, booking: b ? { bookingId: b.bookingId, slotStartsAt: b.slotStartsAt, status: b.status } : null }
}

/** 보는 사람의 접근 확인: 이용자는 본인 문의, 사업자는 멤버십 시설 문의 */
async function loadFor(s: Store, viewer: Viewer, inquiryId: string): Promise<FacilityInquiry> {
  const q = await mustGet(s.get("inquiries", { inquiryId }), "문의", { inquiryId })
  if (viewer.kind === "USER" && q.userId !== viewer.userId) throw new OwndError("FORBIDDEN", "내 문의만 볼 수 있어요.")
  if (viewer.kind === "OPERATOR") await assertMembership(s, viewer.operatorId, q.facilityId)
  return q
}

export async function createInquiry(ctx: Ctx, userId: string, req: CreateInquiryReq): Promise<InquiryDetail> {
  const facilityId = requireString(req.facilityId, "facilityId", { max: 80 })
  const subject = requireString(req.subject, "문의 제목", { max: MAX_SUBJECT }).trim()
  if (!subject) throw new OwndError("VALIDATION_FAILED", "문의 제목을 입력해주세요.")
  const text = body(req.body)
  const key = requireString(req.idempotencyKey, "idempotencyKey", { max: 100 })
  const bookingId = req.bookingId ? requireString(req.bookingId, "bookingId", { max: 80 }) : null
  const at = ctx.clock.now().toISOString()
  const viewer: Viewer = { kind: "USER", userId }
  try {
    return await ctx.repo.tx(async (s) => {
      const prior = await s.get("inquiries", { userId, idempotencyKey: key })
      if (prior) {
        if (prior.facilityId !== facilityId || prior.bookingId !== bookingId) throw new OwndError("IDEMPOTENCY_MISMATCH", "같은 요청 키로 다른 문의가 들어왔어요.")
        return detail(s, prior, viewer)
      }
      await mustGet(s.get("users", { userId }), "사용자")
      const f = await mustGet(s.get("facilities", { facilityId }), "시설", { facilityId })
      if (f.status !== "ACTIVE") throw new OwndError("VALIDATION_FAILED", "지금은 문의를 받지 않는 시설이에요.")
      if (bookingId) {
        const b = await mustGet(s.get("bookings", { bookingId }), "예약", { bookingId })
        if (b.userId !== userId) throw new OwndError("FORBIDDEN", "내 예약에만 문의를 붙일 수 있어요.")
        if (b.facilityId !== facilityId) throw new OwndError("VALIDATION_FAILED", "이 시설의 예약이 아니에요.")
      }
      if ((await s.count("inquiries", { userId, status: "OPEN" })) >= MAX_OPEN_PER_USER)
        throw new OwndError("VALIDATION_FAILED", `답변을 기다리는 문의가 ${MAX_OPEN_PER_USER}개예요. 기존 문의를 닫은 뒤 다시 시도해주세요.`)
      const inquiry: FacilityInquiry = {
        inquiryId: newId("inquiry"),
        facilityId,
        userId,
        bookingId,
        subject,
        status: "OPEN",
        lastMessageAt: at,
        closedAt: null,
        closedBy: null,
        idempotencyKey: key,
        createdAt: at,
        updatedAt: at,
      }
      await s.insert("inquiries", inquiry)
      await s.insert("inquiryMessages", { messageId: newId("inquiryMessage"), inquiryId: inquiry.inquiryId, authorType: "USER", authorId: userId, body: text, createdAt: at })
      await notifyInquiry(s, inquiry, "USER", true, at)
      return detail(s, inquiry, viewer)
    })
  } catch (e) {
    if (e instanceof ConstraintViolationError && isUniqueViolation(e, "idempotency_key")) throw new OwndError("IDEMPOTENCY_MISMATCH", "같은 요청 키가 이미 사용됐어요.")
    throw e
  }
}

export async function myInquiries(ctx: Ctx, userId: string): Promise<{ items: InquirySummary[] }> {
  return ctx.repo.read(async (s) => ({ items: await summaries(s, await s.find("inquiries", { userId }, { orderBy: [["lastMessageAt", "desc"]], limit: 200 }), { kind: "USER", userId }) }))
}

export async function ownerInquiries(ctx: Ctx, operatorId: string, facilityId: string, status?: string | null): Promise<{ items: InquirySummary[]; openCount: number }> {
  const statuses = status ? status.split(",").filter(Boolean) : null
  if (statuses && !statuses.every((x) => (INQUIRY_STATUS as readonly string[]).includes(x))) throw new OwndError("VALIDATION_FAILED", "문의 상태는 OPEN, ANSWERED, CLOSED 중에서 골라주세요.")
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const rows = await s.find("inquiries", { facilityId, ...(statuses ? { status: { in: statuses as InquiryStatus[] } } : {}) }, { orderBy: [["lastMessageAt", "desc"]], limit: 200 })
    return { items: await summaries(s, rows, { kind: "OPERATOR", operatorId }), openCount: await s.count("inquiries", { facilityId, status: "OPEN" }) }
  })
}

export async function getInquiry(ctx: Ctx, viewer: Viewer, inquiryId: string): Promise<InquiryDetail> {
  return ctx.repo.read(async (s) => detail(s, await loadFor(s, viewer, inquiryId), viewer))
}

/** 메시지 추가. 이용자 메시지는 OPEN으로, 사업자 답변은 ANSWERED로 바꾼다. 멱등키는 문의 범위 */
export async function addInquiryMessage(ctx: Ctx, viewer: Viewer, inquiryId: string, input: { body?: unknown; idempotencyKey?: unknown }): Promise<InquiryDetail> {
  const text = body(input.body)
  const key = requireString(input.idempotencyKey, "idempotencyKey", { max: 100 })
  const at = ctx.clock.now().toISOString()
  const authorType = viewer.kind
  const authorId = viewer.kind === "USER" ? viewer.userId : viewer.operatorId
  const scope = `inquiry-message:${inquiryId}:${authorType}`
  const hash = requestHash({ inquiryId, authorType, text })
  return ctx.repo.tx(async (s) => {
    const q = await loadFor(s, viewer, inquiryId)
    if (await findIdempotent(s, scope, key, hash)) return detail(s, q, viewer)
    if (q.status === "CLOSED") throw new OwndError("INVALID_STATE_TRANSITION", "닫힌 문의예요. 새 문의를 열어주세요.")
    const msg: InquiryMessage = { messageId: newId("inquiryMessage"), inquiryId, authorType, authorId, body: text, createdAt: at }
    await s.insert("inquiryMessages", msg)
    const status: InquiryStatus = authorType === "OPERATOR" ? "ANSWERED" : "OPEN"
    await s.update("inquiries", { inquiryId }, { status, lastMessageAt: at, updatedAt: at })
    await notifyInquiry(s, q, authorType, false, at)
    await s.insert("idempotency", { scope, key, requestHash: hash, response: { messageId: msg.messageId }, createdAt: at })
    return detail(s, (await s.get("inquiries", { inquiryId }))!, viewer)
  })
}

/** 닫기(양쪽 모두 가능, 이미 닫혔으면 그대로) */
export async function closeInquiry(ctx: Ctx, viewer: Viewer, inquiryId: string): Promise<InquiryDetail> {
  const at = ctx.clock.now().toISOString()
  return ctx.repo.tx(async (s) => {
    const q = await loadFor(s, viewer, inquiryId)
    if (q.status !== "CLOSED") {
      const by = viewer.kind === "USER" ? viewer.userId : viewer.operatorId
      await s.update("inquiries", { inquiryId }, { status: "CLOSED", closedAt: at, closedBy: by, updatedAt: at })
    }
    return detail(s, (await s.get("inquiries", { inquiryId }))!, viewer)
  })
}

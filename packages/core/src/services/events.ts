// 행동 이벤트 수신: 이벤트 ID 멱등, 세션·실행·후보 외래키 검증, 불일치는 rejected로 격리(analytics_events_rejected).
import type { EventIn, EventsRes } from "../contract/api.ts"
import type { AnalyticsEvent } from "../contract/entities.ts"
import { EVENT_TYPE } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newUuid } from "../contract/ids.ts"
import type { Store } from "../ports/repository.ts"
import { type Ctx } from "./context.ts"

const MAX_BATCH = 200

export async function ingestEvents(ctx: Ctx, userId: string, events: EventIn[]): Promise<EventsRes> {
  if (!Array.isArray(events)) throw new OwndError("VALIDATION_FAILED", "events 배열이 필요해요.")
  if (events.length > MAX_BATCH) throw new OwndError("VALIDATION_FAILED", `한 번에 ${MAX_BATCH}개까지 보낼 수 있어요.`)
  const now = ctx.clock.now()
  const receivedAt = now.toISOString()
  return ctx.repo.tx(async (s) => {
    const res: EventsRes = { accepted: [], duplicates: [], rejected: [] }
    for (const raw of events) {
      const eventId = typeof raw?.eventId === "string" ? raw.eventId : ""
      if (!eventId || eventId.length > 100) {
        await reject(s, eventId || "(없음)", userId, "eventId가 없어요", raw, receivedAt)
        res.rejected.push({ eventId: eventId || "(없음)", reason: "eventId가 없어요" })
        continue
      }
      if (await s.get("events", { eventId })) {
        res.duplicates.push(eventId)
        continue
      }
      const checked = await validate(s, userId, raw, now)
      if (typeof checked === "string") {
        await reject(s, eventId, userId, checked, raw, receivedAt)
        res.rejected.push({ eventId, reason: checked })
        continue
      }
      const ok = await s.insertIgnore("events", { ...checked, receivedAt })
      if (ok) res.accepted.push(eventId)
      else res.duplicates.push(eventId)
    }
    return res
  })
}

async function reject(s: Store, eventId: string, userId: string, reason: string, payload: unknown, receivedAt: string) {
  await s.insert("rejectedEvents", { rejectId: newUuid(), eventId, userId, reason, payload: payload ?? null, receivedAt })
}

/** 통과하면 저장할 이벤트, 실패하면 거절 사유 문자열 */
async function validate(s: Store, userId: string, e: EventIn, now: Date): Promise<Omit<AnalyticsEvent, "receivedAt"> | string> {
  if (!(EVENT_TYPE as readonly string[]).includes(e.type)) return `알 수 없는 이벤트 유형: ${String(e.type)}`
  const session = typeof e.sessionId === "string" ? await s.get("sessions", { sessionId: e.sessionId }) : null
  if (!session || session.userId !== userId) return "세션이 이 사용자의 것이 아니에요"
  const occurredMs = Date.parse(e.occurredAt)
  if (!Number.isFinite(occurredMs)) return "occurredAt 형식 오류"
  if (occurredMs > now.getTime() + 5 * 60000) return "occurredAt이 미래 시각이에요"
  const props: AnalyticsEvent["props"] = {}
  if (e.props && typeof e.props === "object") {
    for (const [k, v] of Object.entries(e.props)) {
      if (v === null || ["string", "number", "boolean"].includes(typeof v)) props[k] = v as string | number | boolean | null
      else return `props.${k}는 단일 값이어야 해요`
    }
  }
  let facilityId = e.facilityId ?? null
  let spaceId = e.spaceId ?? null
  const executionId = e.executionId ?? null
  let candidateId = e.candidateId ?? null
  // (v10) 홈 장소 검색 후보도 앱은 candidateId로 보낸다. 서버가 후보 종류를 확인해 place_candidate_id에 저장한다
  let placeCandidateId: string | null = null
  if (executionId) {
    const exe = await s.get("executions", { executionId })
    if (!exe) return "존재하지 않는 executionId"
    if (exe.userId !== userId) return "다른 사용자의 검색 실행이에요"
  }
  if (candidateId) {
    if (!executionId) return "candidateId에는 executionId가 필요해요"
    const cand = await s.get("candidates", { candidateId })
    if (cand) {
      if (cand.executionId !== executionId) return "후보가 이 검색 실행에 속하지 않아요"
      if (facilityId && facilityId !== cand.facilityId) return "후보의 시설과 facilityId가 달라요"
      facilityId = cand.facilityId
    } else {
      const place = await s.get("placeCandidates", { placeCandidateId: candidateId })
      if (!place) return "존재하지 않는 candidateId"
      if (place.executionId !== executionId) return "후보가 이 검색 실행에 속하지 않아요"
      // 오운디 시설 후보만 facilityId가 있다(공공·카카오 장소 후보는 시설 없음)
      if (facilityId && facilityId !== place.facilityId) return "후보의 시설과 facilityId가 달라요"
      facilityId = place.facilityId
      placeCandidateId = candidateId
      candidateId = null
    }
  }
  if (e.type === "facility_impression" && (!executionId || (!candidateId && !placeCandidateId))) return "facility_impression에는 executionId·candidateId가 필요해요"
  if (e.type === "search_results_viewed" && !executionId) return "search_results_viewed에는 executionId가 필요해요"
  if (["facility_clicked", "facility_viewed", "map_pin_clicked", "slot_viewed"].includes(e.type) && !facilityId) return `${e.type}에는 facilityId가 필요해요`
  let slotId = e.slotId ?? null
  if (["slot_selected", "booking_started"].includes(e.type) && !slotId) return `${e.type}에는 slotId가 필요해요`
  if (slotId) {
    const slot = await s.get("slots", { slotId })
    if (!slot) return "존재하지 않는 slotId"
    if (facilityId && slot.facilityId !== facilityId) return "슬롯이 이 시설에 속하지 않아요"
    facilityId = slot.facilityId
    if (spaceId && spaceId !== slot.spaceId) return "슬롯이 이 공간에 속하지 않아요"
    spaceId = slot.spaceId
  }
  if (facilityId && !(await s.get("facilities", { facilityId }))) return "존재하지 않는 facilityId"
  if (spaceId) {
    const sp = await s.get("spaces", { spaceId })
    if (!sp || (facilityId && sp.facilityId !== facilityId)) return "공간이 시설과 맞지 않아요"
  }
  slotId = slotId ?? null
  return {
    eventId: e.eventId,
    type: e.type,
    userId,
    sessionId: e.sessionId,
    executionId,
    candidateId,
    placeCandidateId,
    facilityId,
    spaceId,
    slotId,
    occurredAt: new Date(occurredMs).toISOString(),
    appVersion: typeof e.appVersion === "string" ? e.appVersion.slice(0, 40) : "unknown",
    props,
  }
}

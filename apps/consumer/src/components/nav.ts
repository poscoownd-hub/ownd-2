// 라우트 주소 만들기. 검색에서 온 경우 executionId(x)·candidateId(c)를 상세→예약까지 이어 붙인다(CONTRACT.md 6절).
import type { BookingChannel } from "@ownd/core/contract"
import { router } from "expo-router"

interface SourceParams {
  executionId?: string | null
  candidateId?: string | null
  channel?: BookingChannel
}

function sourceQuery(src: SourceParams): Record<string, string> {
  const q: Record<string, string> = {}
  if (src.executionId) q.x = src.executionId
  if (src.candidateId) q.c = src.candidateId
  q.ch = src.channel ?? (src.executionId ? "SEARCH" : "DIRECT")
  return q
}

export function openFacility(facilityId: string, src: SourceParams = {}) {
  router.push({ pathname: "/facility/[id]", params: { id: facilityId, ...sourceQuery(src) } })
}
export function openUser(userId: string) {
  router.push({ pathname: "/user/[id]", params: { id: userId } })
}
export function openBooking(bookingId: string) {
  router.push({ pathname: "/booking/[id]", params: { id: bookingId } })
}

/** useLocalSearchParams 값(string | string[])을 하나의 문자열로 */
export function param(v: string | string[] | undefined): string | null {
  if (Array.isArray(v)) return v[0] ?? null
  return v && v.length ? v : null
}

// 행동 이벤트 큐 + 배치 전송 (CONTRACT.md 6절).
// - 앱이 UUID eventId를 만들고, 전송 실패 시 같은 eventId로 재전송한다(서버가 duplicates로 멱등 처리).
// - 전송 전/실패 이벤트는 보관(웹: localStorage, 네이티브: 메모리)했다가 다음 기회(타이머·앱 복귀)에 다시 보낸다.
// - 이벤트는 만든 사용자에게 귀속: 다른 사용자로 로그인한 상태에서는 그 사용자 이벤트만 보낸다.
import { AppState } from "react-native"
import type { EventIn, EventType } from "@ownd/core/contract"
import { APP_VERSION, ApiClientError, api, newKey } from "../lib/api"
import { getSession } from "../lib/session"
import { onHydrated, readJson, writeJson } from "@ownd/app"

interface Queued {
  userId: string
  event: EventIn
  attempts: number
}

const KEY = "ownd.consumer.v2.eventQueue"
const MAX_BATCH = 50
const MAX_QUEUE = 1000

let queue: Queued[] = readJson<Queued[]>(KEY, [])
// 네이티브: 지난 실행에서 못 보낸 이벤트를 불러와 합친다(같은 eventId는 하나만)
onHydrated(() => {
  const stored = readJson<Queued[]>(KEY, [])
  const seen = new Set(queue.map((q) => q.event.eventId))
  queue = [...stored.filter((q) => !seen.has(q.event.eventId)), ...queue].slice(-MAX_QUEUE)
})
let flushing = false
let timer: ReturnType<typeof setTimeout> | null = null
let backoffMs = 1000

/** 개발 확인용 통계(globalThis.__owndAnalytics) */
const analyticsStats = {
  sent: 0,
  accepted: 0,
  duplicates: 0,
  rejected: [] as { eventId: string; type: string; reason: string }[],
  lastError: null as string | null,
  pending: () => queue.length,
  recent: [] as { type: EventType; eventId: string; at: string; executionId: string | null; candidateId: string | null }[],
}
;(globalThis as Record<string, unknown>).__owndAnalytics = analyticsStats

function persist() {
  writeJson(KEY, queue.slice(-MAX_QUEUE))
}

function schedule(ms: number) {
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    void flush()
  }, ms)
}

export interface TrackFields {
  executionId?: string | null
  candidateId?: string | null
  facilityId?: string | null
  spaceId?: string | null
  slotId?: string | null
  props?: EventIn["props"]
}

export function track(type: EventType, f: TrackFields = {}): string | null {
  const s = getSession()
  if (!s) return null
  const event: EventIn = {
    eventId: newKey(),
    type,
    sessionId: s.session.sessionId,
    executionId: f.executionId ?? null,
    candidateId: f.candidateId ?? null,
    facilityId: f.facilityId ?? null,
    spaceId: f.spaceId ?? null,
    slotId: f.slotId ?? null,
    occurredAt: new Date().toISOString(),
    appVersion: APP_VERSION,
    props: f.props ?? {},
  }
  queue.push({ userId: s.user.userId, event, attempts: 0 })
  analyticsStats.recent = [{ type, eventId: event.eventId, at: event.occurredAt, executionId: event.executionId, candidateId: event.candidateId }, ...analyticsStats.recent].slice(0, 50)
  persist()
  schedule(800)
  return event.eventId
}

async function flush(): Promise<void> {
  if (flushing) return
  const s = getSession()
  if (!s) return
  const mine = queue.filter((q) => q.userId === s.user.userId)
  if (!mine.length) return
  flushing = true
  const batch = mine.slice(0, MAX_BATCH)
  const ids = new Set(batch.map((b) => b.event.eventId))
  try {
    analyticsStats.sent += batch.length
    const res = await api.sendEvents(batch.map((b) => b.event))
    analyticsStats.accepted += res.accepted.length
    analyticsStats.duplicates += res.duplicates.length
    for (const r of res.rejected) {
      const type = batch.find((b) => b.event.eventId === r.eventId)?.event.type ?? "?"
      analyticsStats.rejected.push({ eventId: r.eventId, type, reason: r.reason })
      console.warn("[analytics] 서버가 이벤트를 거부했어요", type, r.reason)
    }
    // accepted·duplicates·rejected 모두 서버가 처리 결과를 확정한 것 → 큐에서 제거
    queue = queue.filter((q) => !ids.has(q.event.eventId))
    backoffMs = 1000
    analyticsStats.lastError = null
  } catch (e) {
    const status = e instanceof ApiClientError ? e.status : 0
    analyticsStats.lastError = e instanceof Error ? e.message : String(e)
    if (status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) {
      // 본문 자체가 거부됨(형식 오류) → 같은 내용 재전송은 무의미. 시도 횟수가 쌓이면 버린다.
      for (const q of queue) if (ids.has(q.event.eventId)) q.attempts += 1
      queue = queue.filter((q) => q.attempts < 3)
    }
    // 네트워크/서버 오류 → 보관 후 재전송(같은 eventId)
    backoffMs = Math.min(backoffMs * 2, 30000)
  } finally {
    flushing = false
    persist()
  }
  if (queue.some((q) => q.userId === s.user.userId)) schedule(backoffMs)
}

// 앱 시작 시 보관분 재전송, 백그라운드로 갈 때 즉시 전송, 복귀 시 재시도
schedule(1500)
AppState.addEventListener("change", (st) => {
  if (st === "active") schedule(500)
  else void flush()
})

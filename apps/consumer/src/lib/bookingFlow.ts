// 예약 방식(서버 공개 설정). approval = 신청 → 사장님 승인으로 확정, 앱 결제 없음 / payment = 앱 결제로 확정.
// 이전 서버(설정에 booking이 없음)는 payment로 본다. 화면 문구만 바꾸고, 실제 흐름은 서버가 돌려준 예약 상태를 따른다.
import { useEffect, useState } from "react"
import { api } from "./api"

type BookingFlow = "approval" | "payment"

let cached: Promise<BookingFlow> | null = null
function load(): Promise<BookingFlow> {
  cached ??= api
    .publicConfig()
    .then((c) => c.booking?.flow ?? "payment")
    .catch(() => {
      cached = null
      return "payment" as const
    })
  return cached
}

export function useBookingFlow(): BookingFlow | null {
  const [flow, setFlow] = useState<BookingFlow | null>(null)
  useEffect(() => {
    let alive = true
    void load().then((f) => alive && setFlow(f))
    return () => {
      alive = false
    }
  }, [])
  return flow
}

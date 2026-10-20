// 검색 기준 위치(활동 지역). v2: 서버 프로필(user_profiles.region_code)이 원천이고, 앱은 그 값을 기억해 검색 중심으로만 쓴다.
import { useSyncExternalStore } from "react"
import type { GeoPoint } from "@ownd/core/contract"
import { REGIONS } from "@ownd/core/contract"

const DEFAULT_REGION = "INCHEON_YEONSU"
let current: string = DEFAULT_REGION
const listeners = new Set<() => void>()

function getActivityRegion(): string {
  return current
}
export function setActivityRegion(code: string | null | undefined) {
  const next = code && REGIONS[code] ? code : DEFAULT_REGION
  if (next === current) return
  current = next
  listeners.forEach((l) => l())
}
export function regionCenter(code = current): GeoPoint {
  return REGIONS[code]?.center ?? REGIONS[DEFAULT_REGION].center
}
export function useActivityRegion(): string {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => {
        listeners.delete(l)
      }
    },
    getActivityRegion,
    getActivityRegion,
  )
}

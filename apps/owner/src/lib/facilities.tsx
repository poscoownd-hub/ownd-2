// 내 멤버십 시설 목록 + 현재 시설. 하단 탭 5개가 모두 "현재 시설" 하나를 기준으로 보여준다(상단 시설 전환).
import { createContext, useContext, useEffect, type ReactNode } from "react"
import type { Facility } from "@ownd/core/contract"
import { api } from "./api"
import { setCurrentFacility, useSession } from "./session"
import { useApi, type Loaded } from "./useApi"

interface FacilitiesState {
  list: Loaded<{ items: Facility[] }>
  facilities: Facility[]
  current: Facility | null
}
const Ctx = createContext<FacilitiesState | null>(null)

export function FacilitiesProvider({ children }: { children: ReactNode }) {
  const session = useSession()
  const list = useApi(session ? () => api.owner.facilities() : null, ["owner-facilities", session?.operatorId])
  const facilities = list.data?.items ?? []
  const current = facilities.find((f) => f.facilityId === session?.currentFacilityId) ?? facilities[0] ?? null
  useEffect(() => {
    // An explicitly selected new facility can precede the refreshed list.
    // Only initialize an empty selection; stale cached data must not replace it.
    if (session && current && !session.currentFacilityId) setCurrentFacility(current.facilityId)
  }, [session, current])
  return <Ctx.Provider value={{ list, facilities, current }}>{children}</Ctx.Provider>
}

export function useFacilities(): FacilitiesState {
  const v = useContext(Ctx)
  if (!v) throw new Error("FacilitiesProvider 밖에서 사용")
  return v
}

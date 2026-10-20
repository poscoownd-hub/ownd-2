// 사업자 세션: 실제 로그인(Firebase ID 토큰, authKind="firebase") 또는 개발용 시드 계정 선택(x-ownd-operator, authKind="dev").
// 비밀번호·토큰은 여기 저장하지 않는다(토큰은 Firebase SDK가 보관·갱신). 현재 시설만 기억한다.
import { createStoredValue } from "@ownd/app"
import { firebaseSignOut } from "./firebase"

interface OwnerSession {
  /** 이전 버전 저장분에는 없을 수 있다 → dev로 본다 */
  authKind?: "dev" | "firebase" | "sample"
  operatorId: string
  displayName: string
  facilityIds: string[]
  currentFacilityId: string | null
}

const store = createStoredValue<OwnerSession>("ownd.owner.v2.session")
export const getSession = store.get
export const setSession = store.set
export const useSession = store.use

/** 시설 전환(멤버십 시설만) */
export function setCurrentFacility(facilityId: string) {
  const current = getSession()
  if (!current) return
  setSession({ ...current, currentFacilityId: facilityId, facilityIds: [...new Set([...current.facilityIds, facilityId])] })
}

/** 로그아웃: 앱 세션을 지우고 실제 로그인이면 Firebase 로그인도 끝낸다 */
export async function logout() {
  const kind = getSession()?.authKind
  setSession(null)
  if (kind === "firebase" || kind === "sample") await firebaseSignOut()
}

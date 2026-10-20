// 로그인 세션 보관소: 실제 로그인(Firebase ID 토큰, authKind="firebase") 또는 개발용 시드 사용자(x-ownd-user, authKind="dev").
// 비밀번호·토큰은 저장하지 않는다(토큰은 Firebase SDK가 보관·갱신).
import type { Session, User } from "@ownd/core/contract"
import { createStoredValue } from "@ownd/app"
import { firebaseSignOut } from "./firebase"

interface StoredSession {
  /** 이전 버전 저장분에는 없을 수 있다 → dev로 본다 */
  authKind?: "dev" | "firebase"
  user: User
  session: Session
}

const store = createStoredValue<StoredSession>("ownd.consumer.v2.session")
export const getSession = store.get
export const setSession = store.set
export const useSession = store.use

/** 로그아웃: 앱 세션을 지우고 실제 로그인이면 Firebase 로그인도 끝낸다 */
export async function logout() {
  const kind = getSession()?.authKind
  setSession(null)
  if (kind === "firebase") await firebaseSignOut()
}

// 첫 주소에서도 로그인 상태를 확인해 루트 AuthGate와 서로 다른 화면으로 이동하지 않도록 한다.
import { Redirect } from "expo-router"
import { useSession } from "../lib/session"
import { useSession as useOwnerSession } from "../../../owner/src/lib/session"

export default function Index() {
  const session = useSession()
  const ownerSession = useOwnerSession()
  return <Redirect href={ownerSession ? "/partner" : session ? "/home" : "/login"} />
}

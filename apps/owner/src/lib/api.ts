// 서버 호출은 공용 클라이언트(@ownd/core/client)만 사용한다. 모바일 앱이므로 절대 URL을 넘긴다.
import { Platform } from "react-native"
import { ApiClientError, createApiClient, resolveApiBaseUrl } from "@ownd/core/client"
import { createOwnerSampleClient } from "@ownd/app"
import { getSession } from "./session"
import { currentIdToken } from "./firebase"

// 개발: Android 에뮬레이터는 10.0.2.2(호스트 루프백), 그 외 localhost — EXPO_PUBLIC_API_URL로 바꿀 수 있다. 운영: https만(core resolveApiBaseUrl)
// EXPO_PUBLIC_API_BASE_URL(원점만, 예: https://<API 도메인>)도 받는다 — 원점이면 /api가 붙는다
const resolved = resolveApiBaseUrl({ configured: process.env.EXPO_PUBLIC_API_URL || process.env.EXPO_PUBLIC_API_BASE_URL, platform: Platform.OS, isDev: __DEV__, allowLocalHttp: process.env.EXPO_PUBLIC_ALLOW_LOCAL_HTTP_API === "1" })
export const API_BASE_URL = resolved.url
/** API 주소 설정 오류(운영 빌드에 https 주소 없음 등). 있으면 로그인 화면이 대신 보여준다 */
export const API_CONFIG_ERROR = resolved.error

const liveApi = createApiClient({
  baseUrl: API_BASE_URL,
  // 실제 로그인은 매 요청 Firebase ID 토큰(서버가 검증), 개발용은 시드 사업자 헤더
  getAuth: async () => {
    const s = getSession()
    if (s?.authKind === "sample") return {}
    // 세션 연결 전(로그인 직후 /auth/owner/session 호출)에도 Firebase 토큰을 붙인다
    if (!s || s.authKind === "firebase") return { idToken: await currentIdToken() }
    return { operatorId: s.operatorId }
  },
})

export const api = createOwnerSampleClient(liveApi, () => getSession()?.authKind === "sample")

export { ApiClientError }
export { errorMessage, isUnreachable, newKey } from "@ownd/app"

/** 서버 상대 경로("/media/...")를 절대 URL로. 저장소 키(상대 경로가 아닌 것)는 null */
export function media(path: string | null | undefined): string | null {
  if (!path || !(path.startsWith("/") || /^https?:\/\//.test(path))) return null
  return api.mediaUrl(path)
}

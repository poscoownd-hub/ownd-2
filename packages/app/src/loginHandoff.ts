// 로컬 웹 로그인 넘겨주기(개발용 원점 분리 대응): 소비자 앱 로그인 화면(localhost:8081)에서 ownd partners로 Google 로그인한 뒤
// 사장님 앱(8082)으로 넘어간다. 원점(포트)이 달라 Firebase 로그인 상태·앱 세션 저장소를 공유하지 못하므로,
// 팝업 결과의 Google ID 토큰을 받는 쪽 주소의 해시(#)로 넘기고, 받는 쪽이 그 토큰으로 자기 원점의 Firebase에 다시 로그인한다.
// - 해시는 서버로 전송되지 않고, 받는 쪽은 읽자마자 주소창에서 지운다(새로고침·기록에 남지 않음).
// - Google ID 토큰은 약 1시간 유효하고 Firebase 로그인에만 쓴다. 오운디 서버는 이 토큰을 받지 않는다(Firebase ID 토큰만 검증).
import { Platform } from "react-native"

const PARAM = "ownd_google_id_token"

/** 받는 앱 로그인 화면 주소(같은 호스트, 다른 포트) + 토큰 해시 */
export function loginHandoffUrl(port: number, googleIdToken: string): string {
  const { protocol, hostname } = window.location
  return `${protocol}//${hostname}:${port}/login#${PARAM}=${encodeURIComponent(googleIdToken)}`
}

let taken: string | null | undefined
/** 받는 쪽: 주소 해시의 토큰을 한 번만 꺼내고 주소창에서 지운다(웹이 아니거나 없으면 null) */
export function takeLoginHandoff(): string | null {
  if (taken !== undefined) return taken
  taken = null
  if (Platform.OS !== "web" || typeof window === "undefined") return taken
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""))
  const token = hash.get(PARAM)
  if (!token) return taken
  stripHash()
  taken = token
  return taken
}

function stripHash(): void {
  if (Platform.OS !== "web" || typeof window === "undefined" || !window.location.hash.includes(PARAM)) return
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
}

/**
 * 주소창에서 토큰 해시를 지운다. 라우터가 처음 주소(해시 포함)로 기록을 다시 쓸 수 있어 화면이 뜬 뒤 잠시 동안 몇 번 더 지운다.
 * 돌려주는 함수로 남은 예약을 취소한다.
 */
export function clearLoginHandoffFromUrl(): () => void {
  stripHash()
  const timers = [50, 250, 1000, 3000].map((ms) => setTimeout(stripHash, ms))
  return () => timers.forEach(clearTimeout)
}

/** 넘겨받은 Google 로그인 실패 문구(이메일·비밀번호 문구 대신) */
export function loginHandoffErrorMessage(e: unknown): string | null {
  const code = (e as { code?: unknown })?.code
  if (code === "auth/invalid-credential" || code === "auth/invalid-idp-response" || code === "auth/user-token-expired") return "넘겨받은 Google 로그인 정보가 만료됐거나 올바르지 않아요. 로그인 화면(localhost:8081)에서 다시 로그인해주세요."
  return null
}

/** 처음 가입할 때 서버가 요구하는 2~20자 이름으로 맞춘다(Google 계정 이름 기준) */
export function signupDisplayName(name: string | null): string | undefined {
  const n = (name ?? "").replace(/[\u0000-\u001f<>]/g, "").trim().slice(0, 20).trim()
  return n.length >= 2 ? n : undefined
}

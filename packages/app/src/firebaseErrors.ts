const AUTH_MESSAGES: Record<string, string> = {
  "auth/invalid-credential": "이메일 또는 비밀번호가 맞지 않아요.",
  "auth/wrong-password": "이메일 또는 비밀번호가 맞지 않아요.",
  "auth/user-not-found": "이메일 또는 비밀번호가 맞지 않아요.",
  "auth/invalid-email": "이메일 또는 비밀번호가 맞지 않아요.",
  "auth/email-already-in-use": "이미 가입된 이메일이에요. 로그인해주세요.",
  "auth/account-exists-with-different-credential": "이 이메일은 다른 로그인 방법으로 가입되어 있어요. 기존 로그인 방법으로 로그인해주세요.",
  "auth/credential-already-in-use": "이 Google 계정은 다른 OWND 계정에 연결되어 있어요. 기존 로그인 방법으로 로그인해주세요.",
  "auth/weak-password": "비밀번호를 8자 이상으로 더 안전하게 만들어주세요.",
  "auth/too-many-requests": "시도가 많아 잠시 막혔어요. 잠시 후 다시 시도해주세요.",
  "auth/network-request-failed": "인증 서버에 연결할 수 없어요. 네트워크를 확인해주세요.",
  "auth/operation-not-allowed": "이 로그인 방법이 아직 켜져 있지 않아요(운영자 설정 필요).",
  "auth/popup-blocked": "브라우저에서 로그인 창이 차단됐어요. 팝업을 허용하고 다시 시도해주세요.",
  "auth/popup-closed-by-user": "Google 로그인이 취소됐어요.",
}

/** Firebase 오류 코드 → 화면 문구(이메일 존재 여부를 드러내지 않는다). Firebase 오류가 아니면 null */
export function firebaseErrorMessage(error: unknown): string | null {
  const code = (error as { code?: unknown })?.code
  if (typeof code !== "string" || !code.startsWith("auth/")) return null
  return AUTH_MESSAGES[code] ?? "로그인 중 문제가 생겼어요. 다시 시도해주세요."
}

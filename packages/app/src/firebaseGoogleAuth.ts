type NativeGoogleSdk = {
  configure: (options: { webClientId: string }) => void
  checkPlayServices: () => Promise<void>
  presentExplicitSignIn: () => Promise<{ type: string; data?: { idToken?: string | null } | null }>
}

/** Android 계정 선택 결과만 Firebase에 전달한다. 토큰/SDK 오류를 로그에 남기지 않는다. */
export async function nativeGoogleIdToken(sdk: NativeGoogleSdk, webClientId: string | undefined): Promise<string> {
  const clientId = webClientId?.trim()
  if (!clientId) throw new Error("Android Google 로그인 설정(EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID)이 없어요.")
  sdk.configure({ webClientId: clientId })
  await sdk.checkPlayServices()
  const result = await sdk.presentExplicitSignIn()
  if (result.type === "cancelled") throw new Error("Google 로그인을 취소했어요.")
  const token = result.type === "success" ? result.data?.idToken?.trim() : null
  if (!token) throw new Error("Google 로그인 토큰을 받지 못했어요. 다시 시도해주세요.")
  return token
}

export type GoogleAuthDependencies<TAuth, TProvider, TCredential, TResolver> = {
  getAuth: () => TAuth
  provider: TProvider
  popupResolver: TResolver
  credentialFromIdToken: (idToken: string) => TCredential
  signInWithPopup: (auth: TAuth, provider: TProvider, resolver: TResolver) => Promise<unknown>
  signInWithCredential: (auth: TAuth, credential: TCredential) => Promise<unknown>
  /** 팝업 결과에서 Google ID 토큰 꺼내기(다른 원점의 앱으로 로그인을 넘길 때 쓴다). 없으면 null */
  idTokenFromPopupResult?: (result: unknown) => string | null
  /** 네이티브 플랫폼에서만 주입. 웹 번들은 네이티브 SDK를 로드하지 않는다. */
  nativeSignIn?: () => Promise<string>
}

/** Adapts web popup and native Google ID-token flows to the same Firebase Auth instance. */
export function createGoogleAuthActions<TAuth, TProvider, TCredential, TResolver>(deps: GoogleAuthDependencies<TAuth, TProvider, TCredential, TResolver>) {
  const actions = {
    /** 웹은 기존 팝업, 네이티브는 SDK 토큰을 Firebase 자격 증명으로 교환한다. */
    async googleSignIn(): Promise<{ googleIdToken: string | null }> {
      if (!deps.nativeSignIn) return actions.googlePopupSignIn()
      const googleIdToken = await deps.nativeSignIn()
      await actions.googleCredentialSignIn(googleIdToken)
      return { googleIdToken }
    },
    /** 웹 팝업 로그인. googleIdToken = 팝업 결과의 Google ID 토큰(꺼낼 수 없으면 null) */
    async googlePopupSignIn(): Promise<{ googleIdToken: string | null }> {
      const result = await deps.signInWithPopup(deps.getAuth(), deps.provider, deps.popupResolver)
      return { googleIdToken: result && deps.idTokenFromPopupResult ? deps.idTokenFromPopupResult(result) : null }
    },
    async googleCredentialSignIn(idToken: string): Promise<void> {
      const token = idToken.trim()
      if (!token) throw new Error("Google sign-in did not return an ID token.")
      await deps.signInWithCredential(deps.getAuth(), deps.credentialFromIdToken(token))
    },
  }
  return actions
}

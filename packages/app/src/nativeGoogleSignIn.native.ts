import { nativeGoogleIdToken } from "./firebaseGoogleAuth.ts"

export async function nativeGoogleSignIn(webClientId: string | undefined): Promise<string> {
  if (!webClientId?.trim()) throw new Error("Android Google 로그인 설정(EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID)이 없어요.")
  const { GoogleOneTapSignIn } = await import("react-native-nitro-google-signin")
  return nativeGoogleIdToken(GoogleOneTapSignIn, webClientId)
}

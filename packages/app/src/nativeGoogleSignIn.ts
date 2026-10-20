// 웹에서는 네이티브 SDK를 번들/초기화하지 않는다. Metro는 Android에서 .native.ts를 선택한다.
export async function nativeGoogleSignIn(_webClientId: string | undefined): Promise<string> {
  throw new Error("네이티브 Google 로그인은 Android 앱에서만 사용할 수 있어요.")
}

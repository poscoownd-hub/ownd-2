import { test } from "node:test"
import assert from "node:assert/strict"

type FakeCredential = { providerId: string; idToken: string }
type GoogleAuthDeps<TAuth> = {
  getAuth: () => TAuth
  provider: { providerId: string }
  popupResolver: { kind: string }
  credentialFromIdToken: (idToken: string) => FakeCredential
  signInWithPopup: (auth: TAuth, provider: { providerId: string }, resolver: { kind: string }) => Promise<unknown>
  signInWithCredential: (auth: TAuth, credential: FakeCredential) => Promise<unknown>
}
type GoogleAuthActionsFactory = <TAuth>(deps: GoogleAuthDeps<TAuth>) => {
  googlePopupSignIn: () => Promise<void>
  googleCredentialSignIn: (idToken: string) => Promise<void>
}

async function loadGoogleAuthModule() {
  try {
    return await import("../src/firebaseGoogleAuth.ts")
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_MODULE_NOT_FOUND") return {}
    throw error
  }
}

async function loadFirebaseErrorsModule() {
  try {
    return await import("../src/firebaseErrors.ts")
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_MODULE_NOT_FOUND") return {}
    throw error
  }
}

test("Google web sign-in delegates to Firebase popup with the configured Google provider", async () => {
  const module = (await loadGoogleAuthModule()) as { createGoogleAuthActions?: GoogleAuthActionsFactory }
  assert.equal(typeof module.createGoogleAuthActions, "function", "Google auth actions should be available")
  if (!module.createGoogleAuthActions) return

  const auth = { id: "firebase-auth" }
  const provider = { providerId: "google.com" }
  const resolver = { kind: "browser-popup-resolver" }
  let popupArgs: [typeof auth, typeof provider, typeof resolver] | undefined
  const actions = module.createGoogleAuthActions({
    getAuth: () => auth,
    provider,
    popupResolver: resolver,
    credentialFromIdToken: (idToken) => ({ providerId: "google.com", idToken }),
    signInWithPopup: async (...args) => {
      popupArgs = args
    },
    signInWithCredential: async () => undefined,
  })
  await actions.googlePopupSignIn()

  assert.deepEqual(popupArgs, [auth, provider, resolver])
})

test("Google native ID token is exchanged for a Firebase Google credential", async () => {
  const module = (await loadGoogleAuthModule()) as { createGoogleAuthActions?: GoogleAuthActionsFactory }
  assert.equal(typeof module.createGoogleAuthActions, "function", "Google auth actions should be available")
  if (!module.createGoogleAuthActions) return

  const auth = { id: "firebase-auth" }
  const provider = { providerId: "google.com" }
  const resolver = { kind: "browser-popup-resolver" }
  let credentialArgs: [typeof auth, FakeCredential] | undefined
  const actions = module.createGoogleAuthActions({
    getAuth: () => auth,
    provider,
    popupResolver: resolver,
    credentialFromIdToken: (idToken) => ({ providerId: "google.com", idToken }),
    signInWithPopup: async () => undefined,
    signInWithCredential: async (...args) => {
      credentialArgs = args
    },
  })
  await actions.googleCredentialSignIn("google-id-token")

  assert.deepEqual(credentialArgs, [auth, { providerId: "google.com", idToken: "google-id-token" }])
})

test("Google native sign-in refuses an empty ID token before Firebase is called", async () => {
  const module = (await loadGoogleAuthModule()) as { createGoogleAuthActions?: GoogleAuthActionsFactory }
  assert.equal(typeof module.createGoogleAuthActions, "function", "Google auth actions should be available")
  if (!module.createGoogleAuthActions) return

  let calls = 0
  const actions = module.createGoogleAuthActions({
    getAuth: () => ({ id: "firebase-auth" }),
    provider: { providerId: "google.com" },
    popupResolver: { kind: "browser-popup-resolver" },
    credentialFromIdToken: (idToken) => ({ providerId: "google.com", idToken }),
    signInWithPopup: async () => undefined,
    signInWithCredential: async () => {
      calls += 1
    },
  })
  await assert.rejects(actions.googleCredentialSignIn("  "), /ID token/)
  assert.equal(calls, 0)
})

test("Firebase Google account collisions explain that accounts are not merged automatically", async () => {
  const module = (await loadFirebaseErrorsModule()) as { firebaseErrorMessage?: (error: unknown) => string | null }
  assert.equal(typeof module.firebaseErrorMessage, "function", "Firebase error mapping should be available")
  if (!module.firebaseErrorMessage) return

  assert.equal(
    module.firebaseErrorMessage({ code: "auth/account-exists-with-different-credential" }),
    "이 이메일은 다른 로그인 방법으로 가입되어 있어요. 기존 로그인 방법으로 로그인해주세요.",
  )
  assert.equal(
    module.firebaseErrorMessage({ code: "auth/operation-not-allowed" }),
    "이 로그인 방법이 아직 켜져 있지 않아요(운영자 설정 필요).",
  )
})

test("Google web popup returns the Google ID token so another local origin can continue the login", async () => {
  const { createGoogleAuthActions } = await import("../src/firebaseGoogleAuth.ts")
  const actions = createGoogleAuthActions({
    getAuth: () => ({}),
    provider: {},
    popupResolver: {},
    credentialFromIdToken: (idToken: string) => ({ idToken }),
    signInWithPopup: async () => ({ user: {}, _tokenResponse: { oauthIdToken: "google-id-token" } }),
    signInWithCredential: async () => undefined,
    idTokenFromPopupResult: (r) => (r as { _tokenResponse: { oauthIdToken: string } })._tokenResponse.oauthIdToken,
  })
  assert.deepEqual(await actions.googlePopupSignIn(), { googleIdToken: "google-id-token" })
})

test("플랫폼 로그인은 네이티브 토큰을 Firebase로 교환하고 웹 팝업을 호출하지 않는다", async () => {
  const { createGoogleAuthActions } = await import("../src/firebaseGoogleAuth.ts")
  let exchanged = ""
  const actions = createGoogleAuthActions({
    getAuth: () => ({}), provider: {}, popupResolver: {},
    credentialFromIdToken: (token: string) => token,
    signInWithPopup: async () => { throw new Error("네이티브에서 웹 팝업 호출") },
    signInWithCredential: async (_auth, token) => { exchanged = token },
    nativeSignIn: async () => "native-google-token",
  })
  assert.deepEqual(await actions.googleSignIn(), { googleIdToken: "native-google-token" })
  assert.equal(exchanged, "native-google-token")
})

test("네이티브 토큰 발급이 취소되면 Firebase 교환을 호출하지 않는다", async () => {
  const { createGoogleAuthActions } = await import("../src/firebaseGoogleAuth.ts")
  let calls = 0
  const actions = createGoogleAuthActions({
    getAuth: () => ({}), provider: {}, popupResolver: {},
    credentialFromIdToken: (token: string) => token,
    signInWithPopup: async () => undefined,
    signInWithCredential: async () => { calls++ },
    nativeSignIn: async () => { throw new Error("cancelled") },
  })
  await assert.rejects(actions.googleSignIn(), /cancelled/)
  assert.equal(calls, 0)
})

test("Android SDK 로그인은 설정·Play Services·명시적 계정 선택 후 토큰만 반환한다", async () => {
  const module = await import("../src/firebaseGoogleAuth.ts")
  const calls: string[] = []
  const sdk = {
    configure: ({ webClientId }: { webClientId: string }) => { calls.push(webClientId) },
    checkPlayServices: async () => { calls.push("play-services") },
    presentExplicitSignIn: async () => ({ type: "success", data: { idToken: "native-token" } }),
  }
  assert.equal(await module.nativeGoogleIdToken(sdk, "fixture.apps.googleusercontent.com"), "native-token")
  assert.deepEqual(calls, ["fixture.apps.googleusercontent.com", "play-services"])
  await assert.rejects(module.nativeGoogleIdToken(sdk, ""), /EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID/)
  await assert.rejects(module.nativeGoogleIdToken({ ...sdk, presentExplicitSignIn: async () => ({ type: "cancelled" }) }, "fixture.apps.googleusercontent.com"), /취소/)
  await assert.rejects(module.nativeGoogleIdToken({ ...sdk, presentExplicitSignIn: async () => ({ type: "success", data: { idToken: "" } }) }, "fixture.apps.googleusercontent.com"), /토큰/)
})

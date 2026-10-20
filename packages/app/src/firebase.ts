// Firebase 인증(이메일/비밀번호 및 Google). 공개 클라이언트 설정은 각 앱이 읽어 넘긴다.
// 로그인 유지: 네이티브는 getReactNativePersistence(AsyncStorage), 웹은 browserLocalPersistence.
import { Platform } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"
import { getApps, initializeApp, type FirebaseApp, type FirebaseOptions } from "firebase/app"
import * as FirebaseAuth from "firebase/auth"
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  initializeAuth,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
  type Persistence,
} from "firebase/auth"
import { createGoogleAuthActions } from "./firebaseGoogleAuth.ts"
import { nativeGoogleSignIn } from "./nativeGoogleSignIn"

export { firebaseErrorMessage } from "./firebaseErrors.ts"

// 같은 APK 안에서 두 역할의 어댑터가 동일한 Firebase 앱/로그인을 사용한다.
const authByApp = new WeakMap<FirebaseApp, Auth>()

export function createFirebaseAuth(config: FirebaseOptions, options: { googleWebClientId?: string } = {}) {
  const configured = !!(config.apiKey && config.authDomain && config.projectId && config.appId)
  let auth: Auth | null = null
  function firebaseAuth(): Auth {
    if (!configured) throw new Error("Firebase 설정(EXPO_PUBLIC_FIREBASE_*)이 없어요.")
    if (auth) return auth
    const app = getApps()[0] ?? initializeApp(config)
    const shared = authByApp.get(app)
    if (shared) return (auth = shared)
    // getReactNativePersistence는 react-native 빌드에만 있다(웹 타입 정의에는 없음)
    const rn = (FirebaseAuth as unknown as { getReactNativePersistence?: (s: typeof AsyncStorage) => Persistence }).getReactNativePersistence
    auth = initializeAuth(app, { persistence: Platform.OS === "web" || !rn ? browserLocalPersistence : rn(AsyncStorage) })
    authByApp.set(app, auth)
    return auth
  }
  const google = createGoogleAuthActions({
    getAuth: firebaseAuth,
    provider: new GoogleAuthProvider(),
    popupResolver: browserPopupRedirectResolver,
    credentialFromIdToken: (idToken) => GoogleAuthProvider.credential(idToken),
    signInWithPopup,
    signInWithCredential,
    nativeSignIn: Platform.OS === "web" ? undefined : () => nativeGoogleSignIn(options.googleWebClientId),
    idTokenFromPopupResult: (result) => GoogleAuthProvider.credentialFromResult(result as Parameters<typeof GoogleAuthProvider.credentialFromResult>[0])?.idToken ?? null,
  })
  return {
    firebaseConfigured: configured,
    /** 현재 로그인의 ID 토큰(만료 임박 시 SDK가 갱신). 로그아웃 상태면 undefined */
    async currentIdToken(): Promise<string | undefined> {
      if (!configured) return undefined
      const a = firebaseAuth()
      await a.authStateReady()
      return a.currentUser ? a.currentUser.getIdToken() : undefined
    },
    async emailSignIn(email: string, password: string): Promise<void> {
      await signInWithEmailAndPassword(firebaseAuth(), email, password)
    },
    async emailSignUp(email: string, password: string): Promise<void> {
      await createUserWithEmailAndPassword(firebaseAuth(), email, password)
    },
    /** 현재 로그인한 계정의 표시 이름(Google 계정 이름). 없으면 이메일 앞부분 */
    async currentDisplayName(): Promise<string | null> {
      if (!configured) return null
      const a = firebaseAuth()
      await a.authStateReady()
      const u = a.currentUser
      return u?.displayName?.trim() || u?.email?.split("@")[0] || null
    },
    ...google,
    async firebaseSignOut(): Promise<void> {
      if (configured) await signOut(firebaseAuth()).catch(() => undefined)
    },
  }
}


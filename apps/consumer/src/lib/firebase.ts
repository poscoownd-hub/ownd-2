// Firebase 인증 인스턴스. EXPO_PUBLIC_ 값은 정적 참조만 빌드 시 인라인된다(구조 분해 금지) — 그래서 설정은 앱에서 읽는다.
import { createFirebaseAuth } from "@ownd/app"

export { firebaseErrorMessage } from "@ownd/app"
export const { firebaseConfigured, currentIdToken, emailSignIn, emailSignUp, googleSignIn, googlePopupSignIn, googleCredentialSignIn, currentDisplayName, firebaseSignOut } = createFirebaseAuth({
  apiKey: process.env.EXPO_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.EXPO_PUBLIC_FIREBASE_APP_ID,
  messagingSenderId: process.env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
  storageBucket: process.env.EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET,
}, { googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID })

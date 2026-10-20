import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

test("한 APK의 소비자·사장님 인증 어댑터는 Firebase Auth 초기화를 공유한다", async () => {
  const source = readFileSync(new URL("../src/firebase.ts", import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS }, fileName: "firebase.ts" }).outputText
  const app = {}
  let initializations = 0
  let signOuts = 0
  const auth = { authStateReady: async () => {}, currentUser: null }
  const exports: { createFirebaseAuth?: (config: unknown) => { currentIdToken: () => Promise<unknown>; firebaseSignOut: () => Promise<void> } } = {}
  class Provider { static credential() {} }
  runInNewContext(compiled, {
    exports,
    require: (name: string) => {
      if (name === "react-native") return { Platform: { OS: "android" } }
      if (name === "@react-native-async-storage/async-storage") return {}
      if (name === "firebase/app") return { getApps: () => [app] }
      if (name === "firebase/auth") return {
        GoogleAuthProvider: Provider,
        signOut: async (value: unknown) => { assert.equal(value, auth); signOuts++ },
        getReactNativePersistence: () => ({}),
        initializeAuth: () => { initializations++; if (initializations > 1) throw new Error("auth/already-initialized"); return auth },
      }
      if (name === "./firebaseGoogleAuth.ts") return { createGoogleAuthActions: () => ({}) }
      if (name === "./nativeGoogleSignIn" || name === "./firebaseErrors.ts") return {}
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  assert.ok(exports.createFirebaseAuth)
  const config = { apiKey: "public-test", authDomain: "example.test", projectId: "test", appId: "test" }
  const consumer = exports.createFirebaseAuth(config)
  const owner = exports.createFirebaseAuth(config)
  assert.equal(await consumer.currentIdToken(), undefined)
  await owner.firebaseSignOut()
  assert.equal(signOuts, 1, "샘플 역할에서도 공통 Firebase 로그인을 종료")
  assert.equal(await owner.currentIdToken(), undefined)
  assert.equal(initializations, 1)
})

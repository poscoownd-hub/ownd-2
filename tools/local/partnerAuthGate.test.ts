import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function redirect(consumer: boolean, owner: boolean, segments: string[]) {
  const source = readFileSync(new URL("../../apps/consumer/src/app/_layout.tsx", import.meta.url), "utf8") + "\nexport { AuthGate }\n"
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: "_layout.tsx" }).outputText
  const destinations: string[] = []
  const exports: { AuthGate?: () => unknown } = {}
  runInNewContext(compiled, {
    exports,
    require: (name: string) => {
      if (name === "react") return { useEffect: (fn: () => void) => fn() }
      if (name === "expo-router") return { useSegments: () => segments, useRouter: () => ({ replace: (path: string) => destinations.push(path) }) }
      if (name === "@ownd/app") return { hydrateStorage: async () => {} }
      if (name === "../lib/session") return { useSession: () => consumer ? { user: { userId: "usr_test" } } : null }
      if (name === "../../../owner/src/lib/session") return { useSession: () => owner ? { operatorId: "opr_test" } : null }
      if (name === "../lib/api") return { api: { myProfile: async () => ({ profile: { regionCode: null } }) } }
      if (name === "../lib/region") return { setActivityRegion: () => {} }
      return {}
    },
  })
  assert.ok(exports.AuthGate)
  exports.AuthGate()
  return destinations
}

test("partners 로그인 완료는 소비자 홈 대신 같은 앱의 파트너 홈으로 이동한다", () => {
  assert.deepEqual(redirect(false, true, ["login"]), ["/partner"])
})
test("파트너 내부 화면에서는 로그인 리다이렉트가 반복되지 않는다", () => {
  assert.deepEqual(redirect(false, true, ["partner", "settings"]), [])
})
test("파트너 로그아웃 후에는 공통 로그인 화면으로 돌아간다", () => {
  assert.deepEqual(redirect(false, false, ["partner", "settings"]), ["/login"])
})
test("소비자 세션은 파트너 화면 대신 소비자 홈을 연다", () => {
  assert.deepEqual(redirect(true, false, ["partner"]), ["/home"])
})
test("기존 소비자 화면과 로그인 이동을 유지한다", () => {
  assert.deepEqual(redirect(true, false, ["login"]), ["/home"])
  assert.deepEqual(redirect(true, false, ["(tabs)", "home"]), [])
})

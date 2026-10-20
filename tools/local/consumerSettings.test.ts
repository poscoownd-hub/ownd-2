import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function renderSettings(isDev: boolean) {
  const source = readFileSync(new URL("../../apps/consumer/src/app/(tabs)/my.tsx", import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: "my.tsx",
  }).outputText
  let stateIndex = 0
  const loaders: unknown[] = []
  const exports: { default?: () => unknown } = {}
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  runInNewContext(compiled, {
    exports,
    __DEV__: isDev,
    require: (name: string) => {
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" }
      if (name === "react") return { useState: () => [stateIndex++ === 1, () => {}] }
      if (name === "react-native") return { View: "View" }
      if (name === "expo-router") return { router: { push: () => {} } }
      if (name === "lucide-react-native") return { Settings: "Settings" }
      if (name === "@ownd/ui") return new Proxy({ space: { md: 16, xs: 4 } }, { get: (obj, key) => key in obj ? obj[key as keyof typeof obj] : key })
      if (name.endsWith("/session")) return { useSession: () => ({ authKind: "firebase", user: { userId: "test", displayName: "Test" } }), logout: () => {} }
      if (name.endsWith("/sync")) return { useSync: () => ({ offline: false, lastVersion: 644 }) }
      if (name.endsWith("/useApi")) return { useApi: (loader: unknown) => { loaders.push(loader); return { loading: false, data: null } } }
      if (name.endsWith("/api")) return { api: {}, API_BASE_URL: "https://example.test/api", isUnreachable: () => false, errorMessage: () => "" }
      if (name.endsWith("/ProfileEditSheet")) return { ProfileEditSheet: "ProfileEditSheet" }
      if (name.endsWith("/ProfileHeader")) return { ProfileHeader: "ProfileHeader" }
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  assert.ok(exports.default)
  return { tree: JSON.stringify(exports.default()), loaders }
}

test("배포 앱 설정은 개발용 상태 API를 호출하거나 어댑터 진단을 표시하지 않는다", () => {
  const { tree, loaders } = renderSettings(false)
  assert.equal(loaders[3], null)
  assert.ok(!tree.includes("연결된 어댑터"))
  for (const label of ["로그인", "서버 연결", "동기화 버전", "로그아웃"]) assert.ok(tree.includes(label))
})

test("개발 빌드에서는 기존 어댑터 진단을 유지한다", () => {
  const { tree, loaders } = renderSettings(true)
  assert.equal(typeof loaders[3], "function")
  assert.ok(tree.includes("연결된 어댑터"))
})

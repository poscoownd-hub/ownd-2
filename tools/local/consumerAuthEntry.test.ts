import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function initialDestination(session: unknown, ownerSession: unknown = null): string {
  const filename = new URL("../../apps/consumer/src/app/index.tsx", import.meta.url)
  const source = readFileSync(filename, "utf8")
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    fileName: "index.tsx",
  }).outputText
  const exports: { default?: () => { props: { href: string } } } = {}
  runInNewContext(compiled, {
    exports,
    require: (name: string) => {
      if (name === "react/jsx-runtime") return { jsx: (type: unknown, props: unknown) => ({ type, props }) }
      if (name === "expo-router") return { Redirect: "Redirect" }
      if (name === "../lib/session") return { useSession: () => session }
      if (name === "../../../owner/src/lib/session") return { useSession: () => ownerSession }
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  assert.ok(exports.default)
  return exports.default().props.href
}

test("소비자 앱 첫 진입에서 로그인하지 않은 사용자는 홈 대신 로그인으로 이동한다", () => {
  assert.equal(initialDestination(null), "/login")
})

test("같은 앱의 사장님 세션으로 다시 시작하면 파트너 홈으로 이동한다", () => {
  assert.equal(initialDestination(null, { authKind: "firebase", operatorId: "opr_test" }), "/partner")
})

test("소비자 앱 첫 진입에서 기존 로그인 사용자는 홈으로 이동한다", () => {
  assert.equal(initialDestination({ authKind: "firebase" }), "/home")
})

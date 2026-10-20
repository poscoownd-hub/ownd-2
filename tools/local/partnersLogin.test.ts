import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

async function login(accountType: "customers" | "partners", platform: "android" | "web", rejectOwner = false, choice: "account" | "sample" | "none" = "account", rejectGoogle = false) {
  const filename = new URL("../../apps/consumer/src/app/login.tsx", import.meta.url)
  const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX }, fileName: "login.tsx",
  }).outputText
  const calls: { name: string; value?: unknown }[] = []
  let state = 0
  const values: unknown[] = []
  const exports: { default?: () => unknown } = {}
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  runInNewContext(compiled, {
    exports,
    window: { location: { replace: () => calls.push({ name: "external-handoff" }) } },
    require: (name: string) => {
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx }
      if (name === "react") return { useState: (initial: unknown) => { const index = state++; if (!(index in values)) values[index] = index === 2 ? accountType : initial; return [values[index], (value: unknown) => { values[index] = value }] } }
      if (name === "react-native") return { Platform: { OS: platform }, View: "View" }
      if (name === "@ownd/ui") return { Button: "Button", Screen: "Screen", Touchable: "Touchable", Txt: "Txt", color: {}, radius: {}, space: {} }
      if (name === "@ownd/app") return { signupDisplayName: () => "Test User", OWNER_SAMPLE_OPERATOR_ID: "opr_sample_preview", OWNER_SAMPLE_FACILITY_ID: "fac_sample_preview", OWNER_SAMPLE_NAME: "샘플 사장님" }
      if (name.includes("owner") && name.endsWith("/api")) return { api: { ownerSession: async (value: unknown) => { calls.push({ name: "ownerSession", value }); if (rejectOwner) throw new Error("owner failed"); return { operator: { operatorId: "opr_test", displayName: "Test User" }, facilityIds: [] } } } }
      if (name.includes("owner") && name.endsWith("/session")) return { setSession: (value: unknown) => calls.push({ name: "ownerSessionStored", value }) }
      if (name === "../lib/api") return { API_CONFIG_ERROR: null, APP_VERSION: "test", api: { consumerSession: async () => { calls.push({ name: "consumerSession" }); return { user: { userId: "usr_test" }, session: {} } } }, errorMessage: (e: Error) => e.message }
      if (name === "../lib/firebase") return { firebaseConfigured: true, googleSignIn: async () => { calls.push({ name: "googleSignIn" }); if (rejectGoogle) throw new Error("google failed"); return { googleIdToken: "test-token-not-real" } }, currentDisplayName: async () => "Test User", firebaseSignOut: async () => calls.push({ name: "firebaseSignOut" }), firebaseErrorMessage: () => null }
      if (name === "../lib/session") return { setSession: (value: unknown) => calls.push({ name: "consumerSessionStored", value }) }
      throw new Error(`Unexpected import: ${name}`)
    },
  })
  assert.ok(exports.default)
  const render = () => { state = 0; return exports.default!() }
  const tree = render()
  function find(node: unknown, label = "구글 계정으로 계속하기"): { onPress: () => void } | null {
    if (!node || typeof node !== "object") return null
    if (Array.isArray(node)) { for (const n of node) { const found = find(n, label); if (found) return found } return null }
    const n = node as { type: unknown; props: { label?: string; onPress: () => void; children?: unknown } }
    return n.type === "Button" && n.props.label === label ? n.props : find(n.props?.children, label)
  }
  assert.equal(find(tree, "샘플데이터로 예시 확인하기"), null)
  const button = find(tree); assert.ok(button); button.onPress()
  await new Promise((resolve) => setImmediate(resolve))
  const ready = render()
  if (find(ready, "샘플데이터로 예시 확인하기")) calls.push({ name: "sampleOffered" })
  if (accountType === "partners" && choice !== "none" && !rejectGoogle) {
    assert.ok(!calls.some((c) => c.name === "ownerSession"), "계정 선택 전에 실제 사장님 계정을 생성하지 않음")
    const next = find(ready, choice === "sample" ? "샘플데이터로 예시 확인하기" : "내 계정으로 시작")
    assert.ok(next, "Google 로그인 뒤 계정/샘플 선택이 있어야 함")
    next.onPress()
    await new Promise((resolve) => setImmediate(resolve))
  }
  return calls
}

test("APK partners Google 로그인은 소비자 세션 대신 사장님 세션을 만든다", async () => {
  const calls = await login("partners", "android")
  assert.equal(calls.filter((c) => c.name === "googleSignIn").length, 1)
  assert.equal(calls.filter((c) => c.name === "ownerSession").length, 1)
  assert.ok(calls.some((c) => c.name === "ownerSessionStored" && (c.value as { operatorId?: string })?.operatorId === "opr_test"))
  assert.ok(calls.some((c) => c.name === "consumerSessionStored" && c.value === null))
  assert.ok(!calls.some((c) => ["consumerSession", "external-handoff", "firebaseSignOut"].includes(c.name)))
})

test("웹 partners도 로컬 8082나 다른 앱으로 넘기지 않는다", async () => {
  const calls = await login("partners", "web")
  assert.ok(calls.some((c) => c.name === "ownerSession"))
  assert.ok(!calls.some((c) => c.name === "external-handoff"))
})

test("소비자 Google 로그인은 기존 소비자 흐름을 유지하고 사장님 로컬 세션만 비운다", async () => {
  const calls = await login("customers", "android")
  assert.ok(calls.some((c) => c.name === "consumerSession"))
  assert.ok(!calls.some((c) => c.name === "ownerSession"))
  assert.ok(calls.some((c) => c.name === "ownerSessionStored" && c.value === null))
})

test("Google 로그인 후 partners는 내 계정/샘플 선택을 기다린다", async () => {
  const calls = await login("partners", "android", false, "none")
  assert.ok(calls.some((c) => c.name === "sampleOffered"))
  assert.ok(!calls.some((c) => ["ownerSession", "consumerSession", "ownerSessionStored"].includes(c.name)))
})

test("샘플 예시는 실제 계정을 채우지 않고 분리된 샘플 세션으로 시작한다", async () => {
  const calls = await login("partners", "android", false, "sample")
  assert.ok(calls.some((c) => c.name === "ownerSessionStored" && (c.value as { authKind?: string })?.authKind === "sample"))
  assert.ok(!calls.some((c) => ["ownerSession", "consumerSession", "external-handoff"].includes(c.name)))
})

test("Google 로그인 실패 시 샘플 예시도 열리지 않는다", async () => {
  const calls = await login("partners", "android", false, "none", true)
  assert.ok(!calls.some((c) => ["sampleOffered", "ownerSessionStored"].includes(c.name)))
})

test("사장님 세션 연결 실패 시 Firebase 로그인을 되돌리고 사장님 세션을 저장하지 않는다", async () => {
  const calls = await login("partners", "android", true)
  assert.ok(calls.some((c) => c.name === "firebaseSignOut"))
  assert.ok(!calls.some((c) => c.name === "ownerSessionStored" && c.value))
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function routes(segments: string[]) {
  const source = readFileSync(new URL("../../apps/owner/src/lib/navigation.ts", import.meta.url), "utf8")
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS }, fileName: "navigation.ts" }).outputText
  const calls: unknown[] = []
  const base = { push: (href: unknown) => calls.push(href), replace: (href: unknown) => calls.push(href), navigate: (href: unknown) => calls.push(href), back: () => calls.push("back"), canGoBack: () => true }
  const exports: { useRouter?: () => typeof base } = {}
  runInNewContext(compiled, { exports, require: (name: string) => {
    if (name === "expo-router") return { useRouter: () => base, useSegments: () => segments }
    if (name === "react") return { useMemo: (fn: () => unknown) => fn() }
    throw new Error(`Unexpected import: ${name}`)
  } })
  assert.ok(exports.useRouter)
  return { router: exports.useRouter(), calls }
}

test("통합 앱에서 사장님 내부 이동은 소비자 경로와 충돌하지 않는다", () => {
  const { router, calls } = routes(["partner", "(tabs)", "index"])
  router.push("/settings")
  router.replace("/")
  router.navigate({ pathname: "/booking/[id]", params: { id: "bk_test", view: "schedule" } })
  router.push("/partner/facility")
  router.back()
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), ["/partner/settings", "/partner", { pathname: "/partner/booking/[id]", params: { id: "bk_test", view: "schedule" } }, "/partner/facility", "back"])
  assert.equal(router.canGoBack(), true)
})

test("별도 사장님 앱의 기존 경로는 바뀌지 않는다", () => {
  const { router, calls } = routes(["(tabs)", "index"])
  router.push("/facility")
  router.replace("/")
  assert.deepEqual(calls, ["/facility", "/"])
})

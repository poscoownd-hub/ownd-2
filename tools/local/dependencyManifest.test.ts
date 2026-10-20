import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const manifest = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url), "utf8"))

test("직접 의존성의 override는 같은 범위여서 새 npm 설치를 막지 않는다", () => {
  for (const [name, value] of Object.entries(manifest.overrides ?? {})) {
    if (manifest.dependencies?.[name]) assert.equal(value, manifest.dependencies[name], `${name} override 충돌`)
  }
})

test("루트 manifest와 lock의 의존성 선언이 동기화되어 있다", () => {
  for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
    assert.deepEqual(lock.packages[""][field] ?? {}, manifest[field] ?? {}, `${field} 불일치`)
  }
})

test("기본 테스트 명령이 공통 앱의 인증 회귀 테스트를 포함한다", () => {
  assert.ok(manifest.scripts.test.includes("packages/app/test/*.test.ts"))
})

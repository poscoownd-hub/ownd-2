import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

test("공통 UI 팔레트는 순수 흑백·그레이스케일만 사용한다", () => {
  const source = readFileSync(new URL("../../packages/ui/src/tokens.ts", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "")
  const hexColors = [...source.matchAll(/#[0-9a-f]{6}\b/gi)].map(([value]) => value)
  assert.ok(hexColors.length > 10)
  for (const value of hexColors) {
    assert.equal(value.slice(1, 3).toLowerCase(), value.slice(3, 5).toLowerCase(), value)
    assert.equal(value.slice(3, 5).toLowerCase(), value.slice(5, 7).toLowerCase(), value)
  }
  for (const [, red, green, blue] of source.matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)) {
    assert.equal(red, green)
    assert.equal(green, blue)
  }
})

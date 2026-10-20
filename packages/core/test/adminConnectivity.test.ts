import { test } from "node:test"
import assert from "node:assert/strict"
import { runAdminOp } from "../../../server/src/adminOps.ts"
import type { Ctx } from "../src/services/context.ts"

test("Jev 운영 통신 진단은 기본 차단하고 승인한 관리 호출에서만 실제 어댑터를 검사한다", async () => {
  let calls = 0
  const fetchImpl: typeof fetch = async () => {
    calls++
    return new Response(JSON.stringify({ model: "fixture", answers: { p0: { type: "score", score: 3 } } }))
  }
  const deps = { ctx: {} as Ctx, env: { JEV_BASE_URL: "https://api.typesafe.ai/v1/systemone", JEV_API_KEY: "fixture-not-a-real-key" }, jevFetch: fetchImpl }
  const off = await runAdminOp({ op: "jev-connectivity" }, deps)
  assert.equal(off.ok, false)
  if (!off.ok) assert.equal(off.error.code, "FORBIDDEN")
  assert.equal(calls, 0)
  const on = await runAdminOp({ op: "jev-connectivity", url: "https://untrusted.invalid" }, { ...deps, env: { ...deps.env, OWND_ADMIN_OPS: "jev-connectivity" } })
  assert.deepEqual(on, { op: "jev-connectivity", ok: true, result: { reachable: true, judgedCandidates: 1 } })
  assert.equal(calls, 1)
  assert.ok(!JSON.stringify(on).includes(deps.env.JEV_API_KEY))
})

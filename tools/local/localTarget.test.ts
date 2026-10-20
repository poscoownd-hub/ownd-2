import { test } from "node:test"
import assert from "node:assert/strict"
import { assertLocalTarget } from "./localTarget.ts"

test("통합 검증은 로컬 서버에서만 실행하고 운영 API·클라우드 브리지·원격 DB는 거부한다", () => {
  assert.doesNotThrow(() => assertLocalTarget("http://localhost:8787/api", {}, null))
  assert.doesNotThrow(() => assertLocalTarget("http://127.0.0.1:8787/api", { OWND_STORE: "postgres", DATABASE_URL: "postgres://u@localhost:5432/ownd" }, null))
  assert.throws(() => assertLocalTarget("https://h0vd7wx04b.execute-api.ap-northeast-2.amazonaws.com/api", {}, null))
  assert.throws(() => assertLocalTarget("http://127.0.0.1:8787/api", {}, "cloud"))
  assert.throws(() => assertLocalTarget("http://localhost:8787/api", { OWND_STORE: "postgres", DATABASE_URL: "postgres://u@db.example.com:5432/ownd" }, null))
})

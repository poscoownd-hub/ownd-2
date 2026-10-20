import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { readFileSync } from "node:fs"

test("소비자 Android/Web 설정은 불필요한 iOS Google 설정 없이 해석된다", () => {
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL("../../node_modules/expo/bin/cli", import.meta.url)), "config", "--type", "public", "--json",
  ], {
    cwd: fileURLToPath(new URL("../../apps/consumer", import.meta.url)),
    env: { ...process.env, EXPO_NO_DOTENV: "1" }, encoding: "utf8",
  })
  assert.equal(result.status, 0, "소비자 Expo 설정 해석 실패")
  assert.deepEqual(JSON.parse(result.stdout).platforms, ["android", "web"])
})

test("partners는 플랫폼 차단 없이 사장님 세션을 만들고 소비자 가입으로 이어지지 않는다", () => {
  const source = readFileSync(new URL("../../apps/consumer/src/app/login.tsx", import.meta.url), "utf8")
  assert.ok(!source.includes('accountType === "partners" && Platform.OS !== "web"'))
  assert.ok(!source.includes("window.location.replace"))
  const branch = source.slice(source.indexOf('if (accountType === "partners")'), source.indexOf("await startConsumerSession()"))
  assert.match(branch, /setPartnerReady\(true\)/)
  assert.match(source, /ownerApi\.ownerSession\(/)
  assert.match(source, /authKind: "sample"/)
  assert.match(branch, /return/)
})

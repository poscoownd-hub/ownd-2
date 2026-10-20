import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, readFile, readdir, chmod, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { once } from "node:events"
import { createCloudBridge, verifyPrincipal, type BridgeConfig } from "./cloudBridge.ts"

test("bridge failure, recovery, retry and concurrency boundaries", async t => {
  const dir = await mkdtemp(join(tmpdir(), "ownd-bridge-test-"))
  const modeFile = join(dir, "mode"), calls = join(dir, "calls"), cli = join(dir, "aws")
  const source = [
    "#!" + process.execPath,
    "const fs=require('node:fs');const mode=fs.readFileSync(" + JSON.stringify(modeFile) + ",'utf8');",
    "const a=process.argv.slice(2);if(a[0]==='sts'){console.log(JSON.stringify({Arn:mode==='root'?'arn:aws:iam::309487860458:root':'arn:aws:iam::309487860458:user/ownd-local-invoker'}));process.exit(0)}",
    "fs.appendFileSync(" + JSON.stringify(calls) + ",'invoke\\n');",
    "if(process.env.AWS_MAX_ATTEMPTS!=='1')process.exit(9);",
    "if(mode==='expired'){console.error('ExpiredTokenException PRIVATE_SENTINEL');process.exit(1)}",
    "if(mode==='denied'){console.error('AccessDeniedException PRIVATE_SENTINEL');process.exit(1)}",
    "if(mode==='function'){console.log(JSON.stringify({FunctionError:'Unhandled'}));process.exit(0)}",
    "const finish=()=>{fs.writeFileSync(a.at(-1),mode==='invalid'?'{}':JSON.stringify({statusCode:200,headers:{'content-type':'application/json'},bodyBase64:Buffer.from(JSON.stringify({ok:true})).toString('base64')}));console.log('{}')};",
    "setTimeout(finish,mode==='slow'?1000:0);",
  ].join("\n")
  await writeFile(cli, source); await chmod(cli, 0o700)
  const config: BridgeConfig = { cli, profile: "ownd", region: "ap-northeast-2", functionName: "ownd-dev-api", invokeTimeoutMs: 300, maxConcurrent: 2, tempRoot: dir }
  const setMode = (v: string) => writeFile(modeFile, v)
  await setMode("root")
  await t.test("root principal rejected", () => assert.rejects(verifyPrincipal(config), /Unexpected AWS principal/))
  await setMode("success")
  await t.test("invoker principal accepted", () => verifyPrincipal(config))
  const server = createCloudBridge(config)
  server.listen(0, "127.0.0.1"); await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const url = "http://127.0.0.1:" + address.port + "/api/health"
  const request = async (method = "GET", body?: string) => {
    const response = await fetch(url, { method, headers: { origin: "http://localhost:8081" }, body })
    const text = await response.text()
    assert.ok(!text.includes("PRIVATE_SENTINEL"))
    assert.equal(response.headers.get("access-control-allow-origin"), "http://localhost:8081")
    return { status: response.status, data: text ? JSON.parse(text) : null }
  }
  try {
    await t.test("preflight is local, no Lambda invocation", async () => {
      const before = await readFile(calls, "utf8").catch(() => "")
      assert.equal((await request("OPTIONS")).status, 204)
      assert.equal(await readFile(calls, "utf8").catch(() => ""), before)
    })
    await t.test("expired AWS credentials keep app authentication distinct", async () => {
      await setMode("expired")
      const r = await request()
      assert.equal(r.status, 503); assert.equal(r.data.error.code, "AWS_AUTH_REQUIRED")
    })
    await t.test("next request recovers without restarting bridge", async () => {
      await setMode("success")
      assert.deepEqual(await request(), { status: 200, data: { ok: true } })
    })
    await t.test("permission error is sanitized", async () => {
      await setMode("denied")
      assert.equal((await request()).data.error.code, "SERVICE_UNAVAILABLE")
    })
    for (const mode of ["function", "invalid"]) await t.test(mode + " response does not crash bridge", async () => {
      await setMode(mode); assert.equal((await request()).status, 502)
    })
    await t.test("timed out write is uncertain and never retried", async () => {
      await setMode("slow")
      const before = (await readFile(calls, "utf8")).split("\n").length
      const r = await request("POST", "{}")
      assert.equal(r.status, 504); assert.equal(r.data.error.code, "REQUEST_OUTCOME_UNKNOWN")
      assert.equal((await readFile(calls, "utf8")).split("\n").length - before, 1)
    })
    await t.test("timed out read can be explicitly retried", async () => {
      const r = await request(); assert.equal(r.status, 504); assert.equal(r.data.error.code, "SERVICE_UNAVAILABLE")
      await setMode("success"); assert.equal((await request()).status, 200)
    })
    await t.test("oversized request rejected before invocation", async () => {
      const before = await readFile(calls, "utf8")
      assert.equal((await request("POST", "x".repeat(4_000_001))).status, 413)
      assert.equal(await readFile(calls, "utf8"), before)
    })
    await t.test("parallel CLI invocations are bounded and recover", async () => {
      await setMode("slow")
      const results = await Promise.all(Array.from({ length: 6 }, () => request()))
      assert.equal(results.filter(r => r.status === 503).length, 4)
      assert.equal(results.filter(r => r.status === 504).length, 2)
      await setMode("success"); assert.equal((await request()).status, 200)
    })
  } finally {
    await new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()))
    server.closeAllConnections()
    const after = (await readdir(dir)).filter(x => x.startsWith("ownd-invoke-"))
    assert.deepEqual(after, [], "request temporary files must be cleaned")
    await rm(dir, { recursive: true, force: true })
  }
})

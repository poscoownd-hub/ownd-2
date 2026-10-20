import test from "node:test"
import assert from "node:assert/strict"
import { createApiClient, ApiClientError, UNREACHABLE_MESSAGE, resolveApiBaseUrl } from "../src/client/index.ts"
test("client timeouts are bounded, distinguish uncertain writes, and do not retry", async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = ((_input: unknown, init?: RequestInit) => {
    calls++
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }))
  }) as typeof fetch
  const api = createApiClient({ baseUrl: "http://test.invalid/api", getAuth: () => ({ userId: "usr_minsu" }), requestTimeoutMs: 20 })
  try {
    await assert.rejects(api.devStatus(), e => e instanceof ApiClientError && e.status === 504 && e.error.code === "SERVICE_UNAVAILABLE")
    await assert.rejects(api.devLoginUser("usr_minsu"), e => e instanceof ApiClientError && e.status === 504 && e.error.code === "REQUEST_OUTCOME_UNKNOWN")
    assert.equal(calls, 2)
    globalThis.fetch = async () => new Response(JSON.stringify({ version: 9 }), { status: 200, headers: { "content-type": "application/json" } })
    assert.deepEqual(await api.syncVersion(), { version: 9 })
  } finally { globalThis.fetch = original }
})

test("API base URL: dev defaults, https-only release, origin-only gets /api", () => {
  assert.deepEqual(resolveApiBaseUrl({ configured: undefined, platform: "android", isDev: true }), { url: "http://10.0.2.2:8787/api", error: null })
  assert.deepEqual(resolveApiBaseUrl({ configured: "", platform: "ios", isDev: true, devPort: 8898 }), { url: "http://localhost:8898/api", error: null })
  assert.equal(resolveApiBaseUrl({ configured: undefined, platform: "android", isDev: false }).error !== null, true)
  assert.equal(resolveApiBaseUrl({ configured: "http://api.example.com/api", platform: "android", isDev: false }).error !== null, true)
  assert.equal(resolveApiBaseUrl({ configured: "not a url", platform: "android", isDev: true }).error !== null, true)
  for (const configured of ["https://abc.execute-api.ap-northeast-2.amazonaws.com", "https://abc.execute-api.ap-northeast-2.amazonaws.com/", " https://abc.execute-api.ap-northeast-2.amazonaws.com/api/ "]) {
    assert.deepEqual(resolveApiBaseUrl({ configured, platform: "android", isDev: false }), { url: "https://abc.execute-api.ap-northeast-2.amazonaws.com/api", error: null })
  }
  assert.deepEqual(resolveApiBaseUrl({ configured: "http://localhost:8898/api", platform: "android", isDev: true }), { url: "http://localhost:8898/api", error: null })
  // 로컬 테스트 APK(내장 번들, __DEV__=false): 명시적으로 켰을 때 사설·루프백 http만
  for (const configured of ["http://10.0.2.2:8787/api", "http://localhost:8787/api", "http://127.0.0.1:8787/api", "http://192.168.0.12:8787/api", "http://172.20.1.5:8787", "http://10.1.2.3:8787/api"]) {
    const r = resolveApiBaseUrl({ configured, platform: "android", isDev: false, allowLocalHttp: true })
    assert.equal(r.error, null, configured)
    assert.ok(r.url.endsWith("/api"))
  }
  for (const configured of ["http://api.example.com/api", "http://8.8.8.8:8787/api", "http://172.32.0.1/api", "http://192.169.0.1/api", "http://10.0.2.2.evil.com/api"]) {
    assert.notEqual(resolveApiBaseUrl({ configured, platform: "android", isDev: false, allowLocalHttp: true }).error, null, configured)
  }
  assert.notEqual(resolveApiBaseUrl({ configured: "http://10.0.2.2:8787/api", platform: "android", isDev: false }).error, null, "플래그 없으면 운영 규칙 그대로")
})

test("unreachable server uses one neutral message (not local-only wording)", async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async () => { throw new TypeError("Network request failed") }) as typeof fetch
  try {
    const api = createApiClient({ baseUrl: "https://test.invalid/api", getAuth: () => ({}) })
    await assert.rejects(api.devStatus(), e => e instanceof ApiClientError && e.status === 0 && e.isNetwork && e.error.message === UNREACHABLE_MESSAGE)
    globalThis.fetch = (async () => new Response("<html>bad gateway</html>", { status: 502 })) as typeof fetch
    await assert.rejects(api.devStatus(), e => e instanceof ApiClientError && e.status === 502 && e.error.message === UNREACHABLE_MESSAGE)
    assert.doesNotMatch(UNREACHABLE_MESSAGE, /로컬/)
  } finally {
    globalThis.fetch = original
  }
})

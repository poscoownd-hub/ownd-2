// Private loopback bridge. AWS CLI supplies temporary credentials; no write retries.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import type { ErrorCode } from "../../packages/core/src/contract/errors.ts"
const execute = promisify(execFile)
const EXPECTED_PRINCIPAL = "arn:aws:iam::309487860458:user/ownd-local-invoker"
const ORIGINS = new Set(["8081", "8082"].flatMap(p => ["http://localhost:" + p, "http://127.0.0.1:" + p]))
export interface BridgeConfig {
  cli: string; profile: string; region: string; functionName: string
  invokeTimeoutMs: number; maxConcurrent: number
  tempRoot?: string
}
export function bridgeConfig(): BridgeConfig {
  return { cli: process.env.OWND_AWS_CLI ?? "aws", profile: process.env.OWND_AWS_PROFILE ?? "ownd",
    region: process.env.AWS_REGION ?? "ap-northeast-2", functionName: process.env.OWND_LAMBDA_FUNCTION ?? "ownd-dev-api",
    invokeTimeoutMs: 40_000, maxConcurrent: 8 }
}
function cliOptions(timeout: number) {
  return { timeout, maxBuffer: 1_000_000, env: { ...process.env, AWS_MAX_ATTEMPTS: "1", AWS_RETRY_MODE: "standard" } }
}
export async function verifyPrincipal(config: BridgeConfig): Promise<void> {
  const { stdout } = await execute(config.cli, ["sts", "get-caller-identity", "--profile", config.profile,
    "--region", config.region, "--output", "json", "--no-cli-pager"], cliOptions(15_000))
  if (JSON.parse(stdout).Arn !== EXPECTED_PRINCIPAL) throw new Error("Unexpected AWS principal")
}
function cors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin
  if (origin && ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin)
    res.setHeader("vary", "Origin")
    res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS, HEAD")
    res.setHeader("access-control-allow-headers", "content-type, authorization, x-ownd-user, x-ownd-operator")
    res.setHeader("access-control-max-age", "600")
  }
}
function errorResponse(res: ServerResponse, status: number, code: ErrorCode, message: string) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" })
  res.end(JSON.stringify({ error: { code, message } }))
}
function classify(error: unknown, method: string) {
  const e = error as { stderr?: string; killed?: boolean; code?: string }
  // Classify privately. Never expose stderr, request data, or credentials.
  if (/ExpiredToken|Token.*expired|credentials.*expired|Unable to locate credentials|SSO session.*expired|login.*expired|refresh.*token|InvalidClientTokenId/i.test(e.stderr ?? ""))
    return { status: 503, code: "AWS_AUTH_REQUIRED" as const, message: "AWS 개발 연결 인증이 만료됐어요. Mac에서 aws login --profile ownd --region ap-northeast-2를 실행한 뒤 다시 시도해주세요. 앱 로그인은 유지돼요." }
  if (e.killed || e.code === "ETIMEDOUT" || /Read timeout|Connect timeout/i.test(e.stderr ?? "")) {
    if (!["GET", "HEAD", "OPTIONS"].includes(method))
      return { status: 504, code: "REQUEST_OUTCOME_UNKNOWN" as const, message: "응답 시간이 초과되어 저장 결과를 확인하지 못했어요. 먼저 예약·후기 목록을 새로고침해 확인해주세요. 재시도할 때는 같은 요청 키를 사용해야 해요." }
    return { status: 504, code: "SERVICE_UNAVAILABLE" as const, message: "AWS 응답이 지연되고 있어요. 잠시 후 다시 조회해주세요." }
  }
  return { status: 502, code: "SERVICE_UNAVAILABLE" as const, message: "비공개 AWS 연결을 사용할 수 없어요. Mac의 AWS 로그인과 연결 프로그램 실행 상태를 확인한 뒤 다시 시도해주세요." }
}
export function createCloudBridge(config: BridgeConfig) {
  let active = 0
  const server = createServer(async (req, res) => {
    cors(req, res)
    const method = req.method ?? "GET"
    if (method === "OPTIONS") { res.writeHead(204); res.end(); return }
    if (active >= config.maxConcurrent) {
      errorResponse(res, 503, "SERVICE_UNAVAILABLE", "처리 중인 요청이 많아요. 잠시 후 다시 시도해주세요.")
      req.resume(); return
    }
    active++
    let temp: string | undefined
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 4_000_000) {
          errorResponse(res, 413, "VALIDATION_FAILED", "비공개 AWS 개발 연결은 요청당 최대 4MB까지 전송할 수 있어요.")
          req.resume(); return
        }
        chunks.push(Buffer.from(chunk))
      }
      const headers: Record<string, string> = {}
      for (const [key, value] of Object.entries(req.headers)) if (typeof value === "string") headers[key] = value
      temp = await mkdtemp(resolve(config.tempRoot ?? tmpdir(), "ownd-invoke-"))
      const payload = resolve(temp, "request.json"), response = resolve(temp, "response.json")
      await writeFile(payload, JSON.stringify({ method, path: req.url, headers, bodyBase64: Buffer.concat(chunks).toString("base64") }), { mode: 0o600 })
      const args = ["lambda", "invoke", "--region", config.region, "--function-name", config.functionName,
        "--invocation-type", "RequestResponse", "--cli-binary-format", "raw-in-base64-out", "--payload", "fileb://" + payload,
        "--cli-connect-timeout", "5", "--cli-read-timeout", "35", "--no-cli-pager", "--profile", config.profile, response]
      const { stdout } = await execute(config.cli, args, cliOptions(config.invokeTimeoutMs))
      if (JSON.parse(stdout).FunctionError) throw new Error("Lambda rejected the API request")
      const result = JSON.parse(await readFile(response, "utf8"))
      if (!Number.isInteger(result.statusCode) || result.statusCode < 100 || result.statusCode > 599 ||
          typeof result.bodyBase64 !== "string") throw new Error("Invalid Lambda response")
      await rm(temp, { recursive: true, force: true })
      temp = undefined
      // 로컬 검사 도구가 운영(클라우드) 서버를 로컬로 착각하지 않게 표시한다(tools/local/integration.ts 가 거부)
      res.writeHead(result.statusCode, { ...(result.headers ?? {}), "x-ownd-backend": "cloud" })
      res.end(Buffer.from(result.bodyBase64, "base64"))
    } catch (e) {
      if (temp) {
        await rm(temp, { recursive: true, force: true })
        temp = undefined
      }
      const failure = classify(e, method)
      errorResponse(res, failure.status, failure.code, failure.message)
    } finally {
      if (temp) await rm(temp, { recursive: true, force: true })
      active--
    }
  })
  server.requestTimeout = 45_000
  server.headersTimeout = 10_000
  return server
}
export async function main() {
  const config = bridgeConfig(), port = Number(process.env.OWND_BRIDGE_PORT ?? 8787)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid bridge port")
  try { await verifyPrincipal(config) }
  catch {
    console.error("Cloud bridge requires ownd-local-invoker. Run aws login --profile ownd --region ap-northeast-2.")
    process.exitCode = 1; return
  }
  const server = createCloudBridge(config)
  server.listen(port, "127.0.0.1", () => console.log("Private cloud bridge: http://127.0.0.1:" + port + "/api -> " + config.functionName))
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.close())
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main()

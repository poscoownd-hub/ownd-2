// 공개 HTTPS 진입 어댑터: Amazon API Gateway HTTP API(payload v2.0) → 같은 Lambda의 루프백 서버(main.ts).
// 별도 함수로 배포한다(예: ownd-public-api, handler server/src/publicHttpApi.handler, OWND_LAMBDA_PUBLIC_HTTP=1 빌드).
// 기존 private Invoke 함수(ownd-dev-api, lambda.ts)는 그대로 둔다.
//
// 경계
// - 서버 인증 모드가 firebase가 아니면(설정 누락 포함) 모든 요청을 503으로 거절한다(fail closed). 개발 헤더 인증으로 공개되지 않는다.
// - 관리 작업(op 이벤트)은 받지 않는다. 관리 함수는 별도이며 이 경로와 무관하다.
// - 경로 허용 목록만 전달한다: PUBLIC(로그인 없이 읽기), AUTH(Bearer 필수 — 토큰 검증·주체 연결·소유권은 기존 서비스가 수행),
//   그 외(개발 로그인·개발 시계·제공자 상태·PG 웹훅·관리·알 수 없는 경로)는 404로 차단한다.
// - 테스트 PG(실제 결제 아님) 조작 경로는 기본 차단. OWND_PUBLIC_TEST_PG=enabled일 때만 Bearer 필수로 전달하고,
//   서버가 예약 소유자인지 다시 확인한다(main.ts assertDevPgOwner). 실제 PG는 계약이 없어 연결되어 있지 않다.
// - 요청 헤더는 허용 목록(authorization·content-type·accept)만 전달한다. x-ownd-* 개발 헤더·전송 헤더는 버린다.
// - 메서드·경로·쿼리·본문 크기·base64를 검사한다. 응답은 base64 본문으로 돌려준다.
import { forwardToLocal, type LocalResponse } from "./forward.ts"

export interface HttpApiV2Event {
  version?: string
  rawPath?: string
  rawQueryString?: string
  headers?: Record<string, string | undefined>
  body?: string | null
  isBase64Encoded?: boolean
  requestContext?: { http?: { method?: string } }
  [key: string]: unknown
}
export interface HttpApiV2Result {
  statusCode: number
  headers: Record<string, string>
  body: string
  isBase64Encoded: boolean
}

export type RouteAccess = "PUBLIC" | "AUTH" | "TEST_PG" | "BLOCKED"

const ID = "[A-Za-z0-9_-]{1,80}"
const rx = (method: string, path: string) => ({ method, re: new RegExp(`^${path.replaceAll(":id", ID)}$`) })
/** 로그인 없이 읽는 공개 조회(서버도 인증을 요구하지 않는 라우트만) */
const PUBLIC_ROUTES = [
  rx("GET", "/api/health"),
  rx("GET", "/api/auth/config"),
  rx("GET", "/api/sync/version"),
  rx("GET", "/api/facilities"),
  rx("GET", "/api/facilities/:id"),
  rx("GET", "/api/facilities/:id/slots"),
  rx("GET", "/api/places"),
  rx("GET", "/api/places/external/:id"),
  rx("GET", "/api/parking/nearby"),
  rx("GET", "/api/booking-channels"),
  rx("GET", "/api/public/config"),
  rx("GET", "/media/images/[A-Za-z0-9][A-Za-z0-9._-]{0,120}"),
  rx("GET", "/media/objects/uploads/review-photos/:id/[A-Za-z0-9][A-Za-z0-9._-]{0,120}"),
  rx("GET", "/media/objects/uploads/community-photos/:id/[A-Za-z0-9][A-Za-z0-9._-]{0,120}"),
]
/** Bearer ID 토큰 필수(검증·주체·권한·소유권은 서버 서비스가 판단) */
const AUTH_PREFIXES: Array<{ methods: string[]; re: RegExp }> = [
  { methods: ["POST"], re: /^\/api\/search\/home$/ },
  { methods: ["POST"], re: /^\/api\/auth\/(consumer|owner)\/session$/ },
  { methods: ["GET", "POST"], re: /^\/api\/search\/(conversations|executions)(\/[A-Za-z0-9_-]+)*$/ },
  { methods: ["POST"], re: /^\/api\/events$/ },
  { methods: ["GET", "POST"], re: /^\/api\/bookings(\/[A-Za-z0-9_-]+(\/(payments|cancel|review|reschedule))?)?$/ },
  { methods: ["GET", "PATCH"], re: /^\/api\/me\/(bookings|profile|saved)$/ },
  { methods: ["GET", "POST"], re: /^\/api\/me\/inquiries(\/[A-Za-z0-9_-]+(\/(messages|close))?)?$/ },
  { methods: ["GET", "POST"], re: /^\/api\/me\/notifications(\/read)?$/ },
  { methods: ["GET", "POST", "PATCH", "PUT"], re: /^\/api\/owner(\/[A-Za-z0-9_-]+)+$/ },
  { methods: ["GET"], re: /^\/api\/feed$/ },
  { methods: ["GET", "POST", "DELETE"], re: /^\/api\/facilities\/[A-Za-z0-9_-]+\/(reviews|save)$/ },
  { methods: ["GET", "POST", "DELETE"], re: /^\/api\/users\/[A-Za-z0-9_-]+\/(profile|reviews|followers|following|follow)$/ },
  { methods: ["GET", "POST", "DELETE"], re: /^\/api\/reviews\/[A-Za-z0-9_-]+\/(like|comments)$/ },
  { methods: ["DELETE"], re: /^\/api\/comments\/[A-Za-z0-9_-]+$/ },
  { methods: ["POST"], re: /^\/api\/uploads\/(review|community)-photo$/ },
  { methods: ["GET"], re: /^\/api\/me\/community-posts$/ },
  { methods: ["GET"], re: /^\/api\/community\/posts(\/[A-Za-z0-9_-]+(\/comments)?)?$/ },
  { methods: ["POST"], re: /^\/api\/community\/posts(\/)?$/ },
  { methods: ["PATCH"], re: /^\/api\/community\/posts\/[A-Za-z0-9_-]+$/ },
  { methods: ["POST"], re: /^\/api\/community\/posts\/[A-Za-z0-9_-]+\/(reactions|comments)$/ },
  { methods: ["DELETE"], re: /^\/api\/community\/posts\/[A-Za-z0-9_-]+(\/comments\/[A-Za-z0-9_-]+)?$/ },
  { methods: ["GET"], re: /^\/api\/users\/search$/ },
  { methods: ["GET"], re: /^\/api\/me\/chats$/ },
  { methods: ["POST"], re: /^\/api\/chats$/ },
  { methods: ["GET", "POST"], re: /^\/api\/chats\/[A-Za-z0-9_-]+\/messages$/ },
  { methods: ["POST"], re: /^\/api\/chats\/[A-Za-z0-9_-]+\/read$/ },
  { methods: ["POST"], re: /^\/api\/school-reservations$/ },
  { methods: ["GET", "POST"], re: /^\/api\/me\/workout-logs$/ },
  { methods: ["PATCH", "DELETE"], re: /^\/api\/me\/workout-logs\/[A-Za-z0-9_-]+$/ },
]
/** 테스트 PG(실제 결제 아님): 기본 차단, 명시 허용 시에도 Bearer + 서버의 예약 소유자 확인 */
const TEST_PG = { methods: ["GET", "POST"], re: /^\/api\/dev-pg\/checkout\/[A-Za-z0-9_-]{1,80}(\/(approve|fail))?$/ }

export function classifyRoute(method: string, path: string, env: Record<string, string | undefined> = process.env): RouteAccess {
  if (PUBLIC_ROUTES.some((r) => r.method === method && r.re.test(path))) return "PUBLIC"
  if (TEST_PG.methods.includes(method) && TEST_PG.re.test(path)) return env.OWND_PUBLIC_TEST_PG === "enabled" ? "TEST_PG" : "BLOCKED"
  if (AUTH_PREFIXES.some((r) => r.methods.includes(method) && r.re.test(path))) return "AUTH"
  return "BLOCKED"
}

const MAX_BODY = 1_000_000
const MAX_UPLOAD_BODY = 5_500_000 // 사진 업로드(base64 JSON). Lambda 동기 요청 한도 아래
const FORWARD_HEADERS = ["authorization", "content-type", "accept"]

function json(statusCode: number, code: string, message: string): HttpApiV2Result {
  return { statusCode, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, body: Buffer.from(JSON.stringify({ error: { code, message } })).toString("base64"), isBase64Encoded: true }
}

export type Prepared = { ok: true; method: string; path: string; headers: Record<string, string>; body: Buffer } | { ok: false; result: HttpApiV2Result }

/** 공개 이벤트 검증 → 전달할 요청. 실패면 바로 돌려줄 응답 */
export function preparePublicRequest(event: unknown, env: Record<string, string | undefined> = process.env): Prepared {
  const fail = (s: number, c: string, m: string): Prepared => ({ ok: false, result: json(s, c, m) })
  if (!event || typeof event !== "object" || Array.isArray(event)) return fail(400, "VALIDATION_FAILED", "잘못된 요청이에요.")
  const e = event as HttpApiV2Event
  if ("op" in e) return fail(404, "NOT_FOUND", "없는 경로예요.") // 관리 작업은 이 진입점에서 받지 않는다
  if (env.OWND_AUTH !== "firebase" || !env.FIREBASE_PROJECT_ID) return fail(503, "SERVICE_UNAVAILABLE", "인증 설정이 없어 공개 API를 열지 않았어요.")
  if (e.version !== "2.0") return fail(400, "VALIDATION_FAILED", "지원하지 않는 요청 형식이에요.")
  const method = (e.requestContext?.http?.method ?? "").toUpperCase()
  if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(method)) return fail(405, "NOT_FOUND", "지원하지 않는 메서드예요.")
  const path = e.rawPath ?? ""
  if (!path.startsWith("/") || path.length > 512 || /\/\/|\.\.|%2e|%2f|%5c|[\\\r\n\0]/i.test(path)) return fail(400, "VALIDATION_FAILED", "잘못된 경로예요.")
  const query = e.rawQueryString ?? ""
  if (query.length > 2048 || /[\r\n\0]/.test(query)) return fail(400, "VALIDATION_FAILED", "잘못된 조회 조건이에요.")
  const access = classifyRoute(method, path, env)
  if (access === "BLOCKED") return fail(404, "NOT_FOUND", "없는 경로예요.")
  const inHeaders: Record<string, string> = {}
  for (const [k, v] of Object.entries(e.headers ?? {})) if (typeof v === "string") inHeaders[k.toLowerCase()] = v
  if ((access === "AUTH" || access === "TEST_PG") && !/^Bearer [A-Za-z0-9._-]{20,4096}$/.test(inHeaders.authorization ?? "")) return fail(401, "UNAUTHENTICATED", "로그인이 필요해요.")
  let body: Buffer
  if (e.body == null || e.body === "") body = Buffer.alloc(0)
  else if (typeof e.body !== "string") return fail(400, "VALIDATION_FAILED", "잘못된 본문이에요.")
  else if (e.isBase64Encoded) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(e.body) || e.body.length % 4 !== 0) return fail(400, "VALIDATION_FAILED", "잘못된 본문 인코딩이에요.")
    body = Buffer.from(e.body, "base64")
  } else body = Buffer.from(e.body, "utf8")
  const limit = path === "/api/uploads/review-photo" || path === "/api/uploads/community-photo" ? MAX_UPLOAD_BODY : MAX_BODY
  if (body.length > limit) return fail(413, "VALIDATION_FAILED", "요청 본문이 너무 커요.")
  if (method === "GET" && body.length) return fail(400, "VALIDATION_FAILED", "GET 요청에는 본문을 보낼 수 없어요.")
  const headers: Record<string, string> = {}
  for (const h of FORWARD_HEADERS) if (inHeaders[h] && inHeaders[h]!.length <= 4200 && !/[\r\n]/.test(inHeaders[h]!)) headers[h] = inHeaders[h]!
  // PUBLIC 라우트에는 인증 정보를 넘기지 않는다(공개 조회가 사용자 맥락에 의존하지 않게)
  if (access === "PUBLIC") delete headers.authorization
  return { ok: true, method, path: query ? `${path}?${query}` : path, headers, body }
}

export function toHttpApiResult(res: LocalResponse): HttpApiV2Result {
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(res.headers)) if (!k.startsWith("access-control-") && k !== "vary") headers[k] = v
  return { statusCode: res.statusCode, headers, body: res.body.toString("base64"), isBase64Encoded: true }
}

/** 테스트·조립용: 이미 떠 있는 루프백 서버로 전달하는 핸들러 */
export function createPublicHandler(o: { port: number; ready: () => Promise<void>; env?: Record<string, string | undefined> }) {
  return async (event: unknown): Promise<HttpApiV2Result> => {
    const prepared = preparePublicRequest(event, o.env ?? process.env)
    if (!prepared.ok) return prepared.result
    await o.ready()
    try {
      return toHttpApiResult(await forwardToLocal(o.port, prepared))
    } catch {
      return json(502, "SERVICE_UNAVAILABLE", "API 처리 중 연결 오류가 발생했어요.")
    }
  }
}

let started: Promise<{ port: number; maintenance: () => Promise<void> }> | null = null
/** Lambda 진입점. 인증 모드가 firebase가 아니면 서버를 띄우지 않고 거절한다 */
export async function handler(event: unknown, context: { callbackWaitsForEmptyEventLoop: boolean }): Promise<HttpApiV2Result> {
  context.callbackWaitsForEmptyEventLoop = false
  const prepared = preparePublicRequest(event)
  if (!prepared.ok) return prepared.result
  started ??= (async () => {
    const main = await import("./main.ts")
    const { loadConfig } = await import("../../packages/core/src/config.ts")
    await main.serverReady
    return { port: loadConfig().port, maintenance: main.runRequestMaintenance }
  })()
  const s = await started
  await s.maintenance()
  try {
    return toHttpApiResult(await forwardToLocal(s.port, prepared))
  } catch {
    return json(502, "SERVICE_UNAVAILABLE", "API 처리 중 연결 오류가 발생했어요.")
  }
}

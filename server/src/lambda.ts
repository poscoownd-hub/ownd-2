// Private Lambda Invoke adapter. No public Function URL or development login exposure.
import { serverReady, runRequestMaintenance } from "./main.ts"
import { loadConfig } from "../../packages/core/src/config.ts"
import { forwardToLocal } from "./forward.ts"

interface InvokeRequest {
  method: string
  path: string
  headers?: Record<string, string>
  bodyBase64?: string
}
interface InvokeResponse {
  statusCode: number
  headers: Record<string, string>
  bodyBase64: string
}

export async function handler(event: InvokeRequest, context: { callbackWaitsForEmptyEventLoop: boolean }): Promise<InvokeResponse> {
  context.callbackWaitsForEmptyEventLoop = false
  // 관리 작업은 별도 관리 함수(server/src/adminLambda.ts)에서만 실행한다. 앱 API 함수는 op 이벤트를 항상 거절한다.
  if (event && typeof event === "object" && "op" in event) throw new Error("Admin operations are not accepted by the app API function")
  if (!event || !/^(GET|POST|PATCH|PUT|DELETE|OPTIONS|HEAD)$/.test(event.method) ||
      typeof event.path !== "string" || !event.path.startsWith("/") || event.path.startsWith("//") || /[\r\n]/.test(event.path)) {
    throw new Error("Invalid private API request")
  }
  const body = event.bodyBase64 ? Buffer.from(event.bodyBase64, "base64") : Buffer.alloc(0)
  if (body.length > 4_000_000) throw new Error("Private API body exceeds 4 MB")
  await serverReady
  // Lambda can freeze timers between invocations; expired holds must still be released.
  await runRequestMaintenance()
  const headers = { ...event.headers }
  const res = await forwardToLocal(loadConfig().port, { method: event.method, path: event.path, headers, body })
  return { statusCode: res.statusCode, headers: res.headers, bodyBase64: res.body.toString("base64") }
}

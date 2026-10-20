// 같은 Lambda 안의 루프백 HTTP 서버(main.ts, 127.0.0.1:PORT)로 요청 하나를 전달한다.
// private Invoke 어댑터(lambda.ts)와 공개 HTTPS 어댑터(publicHttpApi.ts)가 같이 쓴다. 전송 헤더는 어댑터가 소유한다.
import { request } from "node:http"

export const MAX_RESPONSE_BYTES = 4_000_000

export interface LocalRequest {
  method: string
  path: string // 경로 + 쿼리
  headers: Record<string, string>
  body: Buffer
}
export interface LocalResponse {
  statusCode: number
  headers: Record<string, string>
  body: Buffer
}

export function forwardToLocal(port: number, req: LocalRequest, timeoutMs = 25_000): Promise<LocalResponse> {
  const headers = { ...req.headers }
  for (const key of Object.keys(headers)) {
    if (["host", "connection", "content-length", "transfer-encoding"].includes(key.toLowerCase())) delete headers[key]
  }
  headers["content-length"] = String(req.body.length)
  return new Promise((resolve, reject) => {
    const r = request({ hostname: "127.0.0.1", port, method: req.method, path: req.path, headers }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      res.on("data", (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) res.destroy(new Error("API response exceeds 4 MB"))
        else chunks.push(chunk)
      })
      res.on("error", reject)
      res.on("end", () => {
        const outputHeaders: Record<string, string> = {}
        for (const [key, value] of Object.entries(res.headers)) {
          if (value !== undefined && !["connection", "transfer-encoding", "content-length"].includes(key))
            outputHeaders[key] = Array.isArray(value) ? value.join(", ") : value
        }
        resolve({ statusCode: res.statusCode ?? 502, headers: outputHeaders, body: Buffer.concat(chunks) })
      })
    })
    r.setTimeout(timeoutMs, () => r.destroy(new Error("API request timeout")))
    r.on("error", reject)
    r.end(req.body)
  })
}

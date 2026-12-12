// 관리 전용 Lambda handler. 앱 API 함수(ownd-dev-api, handler server/src/lambda.handler)와 다른 별도 함수에 연결한다.
// - HTTP 서버를 띄우지 않고 앱 라우트를 노출하지 않는다.
// - 이 함수의 Invoke 권한은 관리용 주체에만 준다(앱용 ownd-local-invoker 금지).
// - 모든 작업은 OWND_ADMIN_OPS 허용 목록에 있어야 실행된다(기본: 전부 꺼짐).
// 패키징: OWND_LAMBDA_ADMIN=1 npm run build:lambda -- <출력 ZIP>  (일반 API ZIP에는 포함되지 않음)
import { Client } from "pg"
import { loadConfig } from "../../packages/core/src/config.ts"
import { createContainer, type Container } from "../../packages/core/src/container.ts"
import { postgresConnectionConfig } from "../../packages/core/src/adapters/postgres/connection.ts"
import { runAdminOp, type AdminResult } from "./adminOps.ts"

let container: Container | null = null

export async function handler(event: unknown, context: { callbackWaitsForEmptyEventLoop: boolean }): Promise<AdminResult> {
  context.callbackWaitsForEmptyEventLoop = false
  container ??= createContainer(loadConfig())
  const { ctx, config } = container
  const result = await runAdminOp(event, {
    ctx,
    env: process.env,
    pgClient: async () => {
      if (config.store !== "postgres") return null
      // 앱 API 저장소와 같은 접속·TLS 설정(PG* 환경변수 + 번들 rds-ca.pem 검증)
      const client = new Client(postgresConnectionConfig())
      await client.connect()
      return client
    },
  })
  if (result.op === "extend-slot-calendar" && event && typeof event === "object" && "scheduled" in event && event.scheduled === true) {
    // A returned error payload counts as a successful async Lambda execution; throw so Lambda can retry.
    if (!result.ok) throw new Error(`Scheduled slot rollover failed: ${result.error.code}`)
    console.info("Scheduled slot rollover", JSON.stringify(result.result))
  }
  return result
}

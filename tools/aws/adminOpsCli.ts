// 관리 전용 Lambda 작업 실행(Mac). 관리 함수의 OWND_ADMIN_OPS에 작업이 허용돼 있어야 동작한다.
//   npm run admin:op -- status
//   npm run admin:op -- apply-migration '{"name":"003_external_sports.sql"}'
//   npm run admin:op -- metrics-recompute '{"days":3}'
//   npm run admin:op -- segments-recompute '{"from":"2026-10-01","to":"2026-10-10"}'
//   npm run admin:op -- maintenance | rejudge-reviews '{"limit":20}' | judge-usage '{"from":"2026-10-01","to":"2026-10-10"}'
// 외부 자료 반영은 npm run sync:eshare -- --target admin-lambda 등으로 한다(수집기가 배치를 만든다).
import { adminInvokeConfig, assertAdminPrincipal, invokeAdmin } from "./adminInvoke.ts"

const [op, json] = process.argv.slice(2)
const ALLOWED = ["status", "apply-migration", "metrics-recompute", "segments-recompute", "maintenance", "rejudge-reviews", "judge-usage"]
if (!op || !ALLOWED.includes(op)) {
  console.error(`작업: ${ALLOWED.join(" | ")}`)
  process.exit(2)
}
const extra = json ? (JSON.parse(json) as Record<string, unknown>) : {}
if ("op" in extra || "batch" in extra) throw new Error("인자에는 op·batch를 넣지 않아요.")
const config = adminInvokeConfig()
await assertAdminPrincipal(config)
console.log(JSON.stringify(await invokeAdmin(config, { ...extra, op }), null, 2))

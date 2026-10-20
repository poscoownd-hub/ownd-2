// 기존 PostgreSQL DB에 추가형 마이그레이션 1개를 적용한다(예: 003_external_sports.sql).
// 마이그레이션 파일은 IF NOT EXISTS로만 작성돼 여러 번 실행해도 기존 테이블·데이터를 바꾸지 않는다.
// 사용: npm run db:apply-migration -- 003_external_sports.sql   (DATABASE_URL 또는 PGHOST 등은 셸 환경에서 주입)
// 비공개 RDS(VPC)에는 Mac에서 접속할 수 없다 → 관리 전용 Lambda의 apply-migration 작업(server/src/adminOps.ts)을 쓴다.
import { Client } from "pg"
import { applyAdditiveMigration } from "../../packages/core/src/adapters/postgres/migrations.ts"
import { postgresConnectionConfig } from "../../packages/core/src/adapters/postgres/connection.ts"

const name = process.argv[2] ?? ""
if (!/^\d{3}_[a-z0-9_]+\.sql$/.test(name)) throw new Error("마이그레이션 파일 이름(예: 003_external_sports.sql)만 받아요. 경로는 받지 않아요.")
const client = new Client(postgresConnectionConfig())
try {
  await client.connect()
  const r = await applyAdditiveMigration(client, name)
  console.log(`마이그레이션 적용: ${r.name} · 이전에 없던 테이블 ${r.tablesBefore.join(", ") || "없음"} · 적용 확인 ${r.applied}`)
} finally {
  await client.end()
}

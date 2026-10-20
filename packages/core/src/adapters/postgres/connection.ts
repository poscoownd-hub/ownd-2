// PostgreSQL 연결 설정(공용). 앱 API 저장소(Pool)·관리 Lambda·마이그레이션 CLI가 같은 설정을 쓴다.
// - 접속 정보: DATABASE_URL이 있으면 그것, 없으면 node-postgres 표준 PG* 환경변수(PGHOST/PGUSER/PGPASSWORD/PGDATABASE/PGPORT).
// - TLS: PGSSLMODE가 require/verify-ca/verify-full(또는 미설정)이고 RDS 공식 CA 번들(PGSSLROOTCERT 또는 배포 ZIP 루트의 rds-ca.pem)이
//   있으면 그 CA로 서버 인증서와 호스트 이름을 검증한다. node-postgres는 PGSSLMODE를 ssl=true(시스템 CA)로만 바꾸므로 CA를 명시한다.
// - 인증서 검증 비활성화(no-verify, rejectUnauthorized=false)는 허용하지 않는다.
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import type { ClientConfig } from "pg"
import { PROJECT_ROOT } from "../../config.ts"

export function postgresConnectionConfig(env: Record<string, string | undefined> = process.env, opts: { projectRoot?: string } = {}): ClientConfig {
  const connectionString = env.DATABASE_URL || undefined
  if (!connectionString && (!env.PGHOST || !env.PGDATABASE)) throw new Error("PostgreSQL에는 DATABASE_URL 또는 PGHOST/PGDATABASE가 필요합니다.")
  const mode = (env.PGSSLMODE ?? "").toLowerCase()
  if (mode === "no-verify" || /sslmode=no-verify/i.test(connectionString ?? "")) throw new Error("PostgreSQL 인증서 검증을 끄는 설정(no-verify)은 허용하지 않아요.")
  const config: ClientConfig = { connectionString, connectionTimeoutMillis: 5000 }
  if (mode === "disable" || mode === "allow" || mode === "prefer") return config // 기존 동작 유지(로컬 DB 등)
  const caPath = env.PGSSLROOTCERT || resolve(opts.projectRoot ?? PROJECT_ROOT, "rds-ca.pem")
  if (existsSync(caPath)) config.ssl = { ca: readFileSync(caPath, "utf8"), rejectUnauthorized: true }
  else if (env.PGSSLROOTCERT) throw new Error("PGSSLROOTCERT 파일을 찾을 수 없어요.")
  return config
}

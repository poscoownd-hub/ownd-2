// 읽기 전용: 저장소 매핑의 모든 테이블·컬럼과 DDL의 인덱스·트리거 존재를 확인한다.
import { readFile } from "node:fs/promises"
import { Client } from "pg"
import { TABLES, snake } from "../../packages/core/src/adapters/sql/specs.ts"

if (!process.env.DATABASE_URL && (!process.env.PGHOST || !process.env.PGDATABASE)) {
  throw new Error("DATABASE_URL 또는 PGHOST/PGDATABASE 접속 설정이 필요합니다.")
}
const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 })
try {
  await client.connect()
  await client.query("BEGIN READ ONLY")
  const sql = await readFile(new URL("../../packages/core/src/adapters/postgres/schema.sql", import.meta.url), "utf8")
  const expectedTables = [...sql.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1])
  const columns = await client.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'")
  const actual = new Set(columns.rows.map(r => `${r.table_name}.${r.column_name}`))
  const errors: string[] = []
  for (const table of expectedTables) {
    if (!columns.rows.some(r => r.table_name === table)) errors.push(`테이블 누락: ${table}`)
  }
  for (const spec of Object.values(TABLES)) {
    for (const [field, type] of Object.entries(spec.cols)) {
      const base = snake(field)
      const names = type === "money" ? [base, `${base}_currency`] : type === "geo" ? [`${base}_lat`, `${base}_lng`] : [base]
      for (const column of names) if (!actual.has(`${spec.table}.${column}`)) errors.push(`컬럼 누락: ${spec.table}.${column}`)
    }
  }
  const indexes = await client.query("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")
  for (const match of sql.matchAll(/CREATE (?:UNIQUE )?INDEX (\w+)/g)) {
    if (!indexes.rows.some(r => r.indexname === match[1])) errors.push(`인덱스 누락: ${match[1]}`)
  }
  const triggers = await client.query("SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema = 'public'")
  for (const match of sql.matchAll(/CREATE TRIGGER (\w+)/g)) {
    if (!triggers.rows.some(r => r.trigger_name === match[1])) errors.push(`트리거 누락: ${match[1]}`)
  }
  if (!errors.length) {
    const state = await client.query("SELECT id, version FROM public.sync_state")
    if (state.rows.length !== 1 || state.rows[0].id !== 1 || BigInt(state.rows[0].version) < 0n) errors.push("sync_state의 단일 행·버전이 유효하지 않습니다.")
  }
  if (errors.length) throw new Error(errors.join("\n"))
  console.log(`스키마 존재 검증 통과: ${expectedTables.length}개 테이블, 저장소 전체 컬럼, DDL 인덱스·트리거, sync_state. 제약 정의와 실제 서비스 흐름은 별도 검증해야 합니다.`)
} finally {
  await client.query("ROLLBACK").catch(() => {})
  await client.end()
}

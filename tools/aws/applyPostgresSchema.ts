// 새 PostgreSQL 데이터베이스에만 초기 스키마를 적용한다. 기존 데이터는 건드리지 않는다.
import { readFile } from "node:fs/promises"
import { Client } from "pg"

const connectionString = process.env.DATABASE_URL
if (!connectionString && (!process.env.PGHOST || !process.env.PGDATABASE)) {
  throw new Error("DATABASE_URL 또는 PGHOST/PGDATABASE 접속 설정이 필요합니다.")
}

const client = new Client({ connectionString, connectionTimeoutMillis: 5000 })
try {
  await client.connect()
  const existing = await client.query("SELECT to_regclass('public.sync_state') AS table_name")
  if (existing.rows[0].table_name) throw new Error("이미 스키마가 적용된 DB입니다. 초기 스키마를 다시 적용하지 않습니다.")
  const sql = await readFile(new URL("../../packages/core/src/adapters/postgres/schema.sql", import.meta.url), "utf8")
  await client.query(sql)
  console.log("PostgreSQL 초기 스키마를 적용했습니다.")
} finally {
  await client.end()
}

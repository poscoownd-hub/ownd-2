import { Pool, types, type PoolClient } from "pg"
import type { CollectionName, FindOptions, Repository, Store } from "../../ports/repository.ts"
import { ConstraintViolationError } from "../../ports/repository.ts"
import { TABLES, snake, type TableSpec } from "../sql/specs.ts"
import { postgresConnectionConfig } from "./connection.ts"

// pg defaults to Date for timestamptz; the shared contract uses ISO UTC strings.
types.setTypeParser(1184, (value) => new Date(value).toISOString())
// pg defaults to a local-midnight Date for DATE columns (facility_metrics_daily.local_date 등).
// The contract's LocalDate is the plain "YYYY-MM-DD" string, so keep the server value as-is.
types.setTypeParser(1082, (value) => value)

export interface PostgresConfig {
  connectionString: string | undefined
}

type Row = Record<string, unknown>

export function encodePostgresFields(spec: TableSpec, field: string, value: unknown): Array<[string, unknown]> {
  if (!(field in spec.cols)) throw new Error(`알 수 없는 필드: ${spec.table}.${field}`)
  const col = snake(field)
  if (spec.cols[field] === "money") {
    const money = value as { amount: number; currency: string } | null
    return [[col, money?.amount ?? null], [`${col}_currency`, money?.currency ?? null]]
  }
  if (spec.cols[field] === "geo") {
    const geo = value as { lat: number; lng: number } | null
    return [[`${col}_lat`, geo?.lat ?? null], [`${col}_lng`, geo?.lng ?? null]]
  }
  // pg encodes JS arrays as PostgreSQL arrays, not JSON. Serialize every JSONB
  // value explicitly, including scalar strings and booleans.
  if (spec.cols[field] === "json") return [[col, value == null ? null : JSON.stringify(value)]]
  return [[col, value === undefined ? null : value]]
}

function decode(spec: TableSpec, row: Row): Row {
  const out: Row = {}
  for (const [field, type] of Object.entries(spec.cols)) {
    const col = snake(field)
    if (type === "money") out[field] = row[col] == null ? null : { amount: Number(row[col]), currency: row[`${col}_currency`] }
    else if (type === "geo") out[field] = row[`${col}_lat`] == null ? null : { lat: Number(row[`${col}_lat`]), lng: Number(row[`${col}_lng`]) }
    else if (type === "int" || type === "real") out[field] = row[col] == null ? null : Number(row[col])
    else out[field] = row[col]
  }
  return out
}

function condition(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    ["in", "ne", "gte", "gt", "lte", "lt"].some((key) => key in value)
}

function whereSql(spec: TableSpec, where: Row | undefined, values: unknown[]): string {
  if (!where) return ""
  const parts: string[] = []
  const bind = (field: string, value: unknown): string => {
    if (spec.cols[field] === "money" || spec.cols[field] === "geo" || spec.cols[field] === "json")
      throw new Error(`조건 조회를 지원하지 않는 컬럼: ${field}`)
    values.push(value)
    return `$${values.length}`
  }
  for (const [field, raw] of Object.entries(where)) {
    if (raw === undefined) continue
    if (!(field in spec.cols)) throw new Error(`알 수 없는 필드: ${spec.table}.${field}`)
    const col = `"${snake(field)}"`
    if (raw === null) parts.push(`${col} IS NULL`)
    else if (condition(raw)) {
      if ("in" in raw) {
        const items = raw.in as unknown[]
        parts.push(items.length ? `${col} IN (${items.map((item) => bind(field, item)).join(",")})` : "FALSE")
      }
      if ("ne" in raw) parts.push(raw.ne === null ? `${col} IS NOT NULL` : `(${col} IS NULL OR ${col} <> ${bind(field, raw.ne)})`)
      for (const [key, op] of [["gte", ">="], ["gt", ">"], ["lte", "<="], ["lt", "<"]] as const)
        if (raw[key] !== undefined) parts.push(`${col} ${op} ${bind(field, raw[key])}`)
    } else parts.push(`${col} = ${bind(field, raw)}`)
  }
  return parts.length ? ` WHERE ${parts.join(" AND ")}` : ""
}

function mapError(error: unknown): never {
  const e = error as Error & { code?: string; constraint?: string }
  if (e.code === "23505") throw new ConstraintViolationError("UNIQUE", e.constraint ?? "unknown", e.message)
  if (e.code === "23503") throw new ConstraintViolationError("FOREIGN_KEY", e.constraint ?? "unknown", e.message)
  if (e.code === "23514" || e.message?.includes("REFUND_EXCEEDS_PAYMENT"))
    throw new ConstraintViolationError("CHECK", e.constraint ?? "REFUND_EXCEEDS_PAYMENT", e.message)
  throw error
}

export class PostgresRepository implements Repository {
  readonly kind = "postgres" as const
  private readonly pool: Pool

  constructor(config: PostgresConfig) {
    if (!config.connectionString && (!process.env.PGHOST || !process.env.PGDATABASE))
      throw new Error("OWND_STORE=postgres에는 DATABASE_URL 또는 PGHOST/PGDATABASE가 필요합니다.")
    this.pool = new Pool({ ...postgresConnectionConfig({ ...process.env, DATABASE_URL: config.connectionString }), max: 10 })
  }

  private store(client: PoolClient): Store {
    const insertParts = (c: CollectionName, row: Row) => {
      const spec = TABLES[c]
      const columns = Object.keys(spec.cols).flatMap((field) => encodePostgresFields(spec, field, row[field]))
      const names = columns.map(([name]) => `"${name}"`)
      return { spec, names, values: columns.map(([, value]) => value), placeholders: columns.map((_, i) => `$${i + 1}`).join(",") }
    }
    return {
      async insert(c, row) {
        const { spec, names, values, placeholders } = insertParts(c, row as Row)
        try { await client.query(`INSERT INTO "${spec.table}" (${names.join(",")}) VALUES (${placeholders})`, values) }
        catch (e) { mapError(e) }
      },
      async insertIgnore(c, row) {
        const { spec, names, values, placeholders } = insertParts(c, row as Row)
        try {
          const result = await client.query(`INSERT INTO "${spec.table}" (${names.join(",")}) VALUES (${placeholders}) ON CONFLICT DO NOTHING`, values)
          return (result.rowCount ?? 0) > 0
        } catch (e) { mapError(e) }
      },
      async upsert(c, row) {
        const { spec, names, values, placeholders } = insertParts(c, row as Row)
        const pk = spec.pk.map((field) => `"${snake(field)}"`)
        const updates = names.filter((name) => !pk.includes(name)).map((name) => `${name} = EXCLUDED.${name}`)
        try {
          await client.query(`INSERT INTO "${spec.table}" (${names.join(",")}) VALUES (${placeholders}) ON CONFLICT (${pk.join(",")}) DO UPDATE SET ${updates.join(",")}`, values)
        } catch (e) { mapError(e) }
      },
      async update(c, where, patch) {
        const spec = TABLES[c]
        const columns = Object.entries(patch as Row).filter(([, value]) => value !== undefined).flatMap(([field, value]) => encodePostgresFields(spec, field, value))
        if (!columns.length) return 0
        const values = columns.map(([, value]) => value)
        const clause = whereSql(spec, where as Row, values)
        if (!clause) throw new Error("조건 없는 UPDATE 금지")
        try {
          const result = await client.query(`UPDATE "${spec.table}" SET ${columns.map(([name], i) => `"${name}" = $${i + 1}`).join(",")}${clause}`, values)
          return result.rowCount ?? 0
        } catch (e) { mapError(e) }
      },
      async get(c, where) {
        const spec = TABLES[c]
        const values: unknown[] = []
        const clause = whereSql(spec, where as Row, values)
        const result = await client.query(`SELECT * FROM "${spec.table}"${clause} LIMIT 1`, values)
        return result.rows[0] ? decode(spec, result.rows[0]) as never : null
      },
      async find(c, where, opts) {
        const spec = TABLES[c]
        const values: unknown[] = []
        const clause = whereSql(spec, where as Row | undefined, values)
        const options = opts as FindOptions<Row> | undefined
        const order = options?.orderBy?.length ? ` ORDER BY ${options.orderBy.map(([field, direction]) => {
          if (!(field in spec.cols)) throw new Error(`알 수 없는 정렬 필드: ${field}`)
          return `"${snake(field)}" ${direction === "desc" ? "DESC" : "ASC"}`
        }).join(",")}` : ""
        const limit = options?.limit ? ` LIMIT ${Math.max(0, Math.floor(options.limit))}` : ""
        const result = await client.query(`SELECT * FROM "${spec.table}"${clause}${order}${limit}`, values)
        return result.rows.map((row: Row) => decode(spec, row)) as never
      },
      async count(c, where) {
        const spec = TABLES[c]
        const values: unknown[] = []
        const result = await client.query(`SELECT COUNT(*) AS n FROM "${spec.table}"${whereSql(spec, where as Row | undefined, values)}`, values)
        return Number(result.rows[0].n)
      },
      async remove(c, where) {
        const spec = TABLES[c]
        const values: unknown[] = []
        const clause = whereSql(spec, where as Row, values)
        if (!clause) throw new Error("조건 없는 DELETE 금지")
        const result = await client.query(`DELETE FROM "${spec.table}"${clause}`, values)
        return result.rowCount ?? 0
      },
    }
  }

  async tx<T>(fn: (s: Store) => Promise<T>, opts?: { derived?: boolean }): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN")
      // Lock the shared counter first: serializes all writers across server instances.
      await client.query("SELECT version FROM sync_state WHERE id = 1 FOR UPDATE")
      const result = await fn(this.store(client))
      if (!opts?.derived) await client.query("UPDATE sync_state SET version = version + 1 WHERE id = 1")
      await client.query("COMMIT")
      return result
    } catch (e) {
      await client.query("ROLLBACK")
      throw e
    } finally { client.release() }
  }

  async read<T>(fn: (s: Store) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query("BEGIN READ ONLY")
      const result = await fn(this.store(client))
      await client.query("COMMIT")
      return result
    } catch (e) {
      await client.query("ROLLBACK")
      throw e
    } finally { client.release() }
  }

  async syncVersion(): Promise<number> {
    const result = await this.pool.query("SELECT version FROM sync_state WHERE id = 1")
    return Number(result.rows[0].version)
  }

  async reset(): Promise<void> {
    throw new Error("PostgreSQL 초기화는 금지되어 있습니다. 새 DB에 스키마를 명시적으로 적용하세요.")
  }

  async close(): Promise<void> { await this.pool.end() }
}

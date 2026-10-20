// node:sqlite 기반 Repository 구현 (로컬 개발: .data/ownd.db).
// - 모든 트랜잭션은 BEGIN IMMEDIATE + 프로세스 내 직렬화(뮤텍스). 같은 연결을 공유하므로 읽기도 같은 큐를 탄다.
// - 고유/CHECK/트리거 위반은 ConstraintViolationError로 변환한다.

import { DatabaseSync, type StatementSync } from "node:sqlite"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import type { CollectionName, Collections, Cond, FindOptions, Repository, Store } from "../../ports/repository.ts"
import { ConstraintViolationError } from "../../ports/repository.ts"
import { TABLES, snake, type TableSpec } from "../sql/specs.ts"
import { SQLITE_BOOKING_EXCLUSIVE_TRIGGER, SQLITE_BOOKING_EXCLUSIVE_V6, SQLITE_BOOKING_OCCUPANCY, SQLITE_SCHEMA, SQLITE_SCHEMA_VERSION, SQLITE_TABLES_DROP_ORDER } from "./schema.ts"

type SqlValue = string | number | null

function encodeColumns(spec: TableSpec, field: string, value: unknown): Array<[string, SqlValue]> {
  const t = spec.cols[field]
  const col = snake(field)
  switch (t) {
    case "money": {
      const m = value as { amount: number; currency: string } | null | undefined
      return [
        [col, m ? m.amount : null],
        [`${col}_currency`, m ? m.currency : null],
      ]
    }
    case "geo": {
      const g = value as { lat: number; lng: number } | null | undefined
      return [
        [`${col}_lat`, g ? g.lat : null],
        [`${col}_lng`, g ? g.lng : null],
      ]
    }
    case "json":
      return [[col, value === undefined || value === null ? null : JSON.stringify(value)]]
    case "bool":
      return [[col, value === undefined || value === null ? null : value ? 1 : 0]]
    default:
      return [[col, value === undefined ? null : (value as SqlValue)]]
  }
}

function encodeScalar(spec: TableSpec, field: string, value: unknown): SqlValue {
  const t = spec.cols[field]
  if (t === "money" || t === "geo" || t === "json") throw new Error(`조건 조회를 지원하지 않는 컬럼: ${field}`)
  if (t === "bool") return value ? 1 : 0
  return value as SqlValue
}

function decodeRow(spec: TableSpec, row: Record<string, SqlValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [field, t] of Object.entries(spec.cols)) {
    const col = snake(field)
    switch (t) {
      case "money": {
        const a = row[col]
        out[field] = a === null || a === undefined ? null : { amount: Number(a), currency: row[`${col}_currency`] }
        break
      }
      case "geo": {
        const lat = row[`${col}_lat`]
        out[field] = lat === null || lat === undefined ? null : { lat: Number(lat), lng: Number(row[`${col}_lng`]) }
        break
      }
      case "json": {
        const v = row[col]
        out[field] = v === null || v === undefined ? null : JSON.parse(String(v))
        break
      }
      case "bool":
        out[field] = row[col] === null ? null : Number(row[col]) === 1
        break
      case "int":
      case "real":
        out[field] = row[col] === null ? null : Number(row[col])
        break
      default:
        out[field] = row[col]
    }
  }
  return out
}

function isCondObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v) && ("in" in v || "ne" in v || "gte" in v || "gt" in v || "lte" in v || "lt" in v)
}

function buildWhere(spec: TableSpec, where: Record<string, Cond<unknown>> | undefined): { sql: string; params: SqlValue[] } {
  if (!where) return { sql: "", params: [] }
  const parts: string[] = []
  const params: SqlValue[] = []
  for (const [field, cond] of Object.entries(where)) {
    if (cond === undefined) continue
    if (!(field in spec.cols)) throw new Error(`알 수 없는 필드: ${spec.table}.${field}`)
    const col = `"${snake(field)}"`
    if (cond === null) {
      parts.push(`${col} IS NULL`)
    } else if (isCondObject(cond)) {
      if ("in" in cond) {
        const arr = cond.in as unknown[]
        if (!arr.length) parts.push("0 = 1")
        else {
          parts.push(`${col} IN (${arr.map(() => "?").join(",")})`)
          for (const v of arr) params.push(encodeScalar(spec, field, v))
        }
      }
      if ("ne" in cond) {
        if (cond.ne === null) parts.push(`${col} IS NOT NULL`)
        else {
          parts.push(`(${col} IS NULL OR ${col} <> ?)`)
          params.push(encodeScalar(spec, field, cond.ne))
        }
      }
      for (const [k, op] of [
        ["gte", ">="],
        ["gt", ">"],
        ["lte", "<="],
        ["lt", "<"],
      ] as const) {
        if (k in cond && cond[k] !== undefined) {
          parts.push(`${col} ${op} ?`)
          params.push(encodeScalar(spec, field, cond[k]))
        }
      }
    } else {
      parts.push(`${col} = ?`)
      params.push(encodeScalar(spec, field, cond))
    }
  }
  return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", params }
}

function mapError(e: unknown, table: string): never {
  const msg = e instanceof Error ? e.message : String(e)
  if (msg.includes("REFUND_EXCEEDS_PAYMENT")) throw new ConstraintViolationError("CHECK", "REFUND_EXCEEDS_PAYMENT", msg)
  if (msg.includes("SLOT_CAPACITY_EXCEEDED")) throw new ConstraintViolationError("CHECK", "bookings_slot_capacity_check", msg)
  if (msg.includes("SLOT_OCCUPIED")) throw new ConstraintViolationError("UNIQUE", "bookings_slot_occupying_uq", msg)
  if (msg.includes("UNIQUE constraint failed") || msg.includes("PRIMARY KEY")) {
    const m = /UNIQUE constraint failed: (.+)$/.exec(msg)
    throw new ConstraintViolationError("UNIQUE", m ? m[1] : table, msg)
  }
  if (msg.includes("CHECK constraint failed")) throw new ConstraintViolationError("CHECK", msg.replace(/.*CHECK constraint failed: /, ""), msg)
  if (msg.includes("FOREIGN KEY constraint failed")) throw new ConstraintViolationError("FOREIGN_KEY", table, msg)
  throw e
}

export class SqliteRepository implements Repository {
  readonly kind = "sqlite" as const
  private db: DatabaseSync
  private queue: Promise<unknown> = Promise.resolve()
  private stmts = new Map<string, StatementSync>()
  readonly path: string

  constructor(path: string) {
    this.path = path
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;")
    const fresh = !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bookings'").get()
    this.db.exec(SQLITE_SCHEMA)
    if (!fresh) this.upgradePlaceSearchColumns()
    this.db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)").run(String(SQLITE_SCHEMA_VERSION))
    if (!fresh) this.upgradeBookingStatusCheck()
    this.initOccupancy(fresh)
  }

  /**
   * (v10 홈 장소 검색) 기존 DB에 컬럼 2개를 더한다. 새 테이블은 위 SQLITE_SCHEMA(IF NOT EXISTS)가 만든다.
   * - search_executions.search_kind: 기존 행은 기본값 SLOT(예약 슬롯 검색)
   * - analytics_events.place_candidate_id: 기존 행은 NULL
   * 행을 바꾸지 않는 추가형 변경이고, 이미 있으면 아무것도 하지 않는다(재실행 안전). 한 트랜잭션으로 둘 다 하거나 둘 다 안 한다.
   */
  private upgradePlaceSearchColumns() {
    const has = (table: string, column: string) => (this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column)
    const steps: string[] = []
    if (!has("search_executions", "search_kind")) steps.push("ALTER TABLE search_executions ADD COLUMN search_kind TEXT NOT NULL DEFAULT 'SLOT' CHECK (search_kind IN ('SLOT','PLACE'))")
    if (!has("analytics_events", "place_candidate_id")) steps.push("ALTER TABLE analytics_events ADD COLUMN place_candidate_id TEXT REFERENCES search_place_candidates(place_candidate_id)")
    if (!steps.length) return
    this.db.exec("BEGIN IMMEDIATE")
    try {
      for (const sql of steps) this.db.exec(sql)
      this.db.exec("COMMIT")
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }

  /**
   * (승인제) 기존 DB의 bookings.status CHECK에 REQUESTED·REJECTED를 더한다. 허용 값만 넓히는 변경이고 행은 그대로 옮긴다.
   * SQLite는 CHECK를 바꿀 수 없어 공식 절차(새 테이블 → 복사 → 교체 → 인덱스·트리거 재생성)를 한 트랜잭션으로 한다. 실패하면 되돌린다.
   * 이미 넓혀진 DB는 아무것도 하지 않는다(재실행 안전).
   */
  private upgradeBookingStatusCheck() {
    const row = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bookings'").get() as { sql?: string } | undefined
    if (!row?.sql || row.sql.includes("'REQUESTED'")) return
    const OLD = "CHECK (status IN ('PENDING_PAYMENT'"
    if (!row.sql.includes(OLD)) throw new Error("bookings 상태 제약 형태를 알 수 없어 자동 변경하지 않았어요(승인제 상태 추가 필요)")
    const deps = this.db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'bookings' AND type IN ('index', 'trigger') AND sql IS NOT NULL").all() as Array<{ sql: string }>
    const createSql = row.sql.replace(/^CREATE TABLE\s+("?bookings"?)/i, "CREATE TABLE bookings__v8").replace(OLD, "CHECK (status IN ('REQUESTED','REJECTED','PENDING_PAYMENT'")
    const fkWas = (this.db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys
    const before = (this.db.prepare("SELECT COUNT(*) AS n FROM bookings").get() as { n: number }).n
    this.db.exec("PRAGMA foreign_keys = OFF")
    try {
      this.db.exec("BEGIN IMMEDIATE")
      try {
        this.db.exec(createSql)
        this.db.exec("INSERT INTO bookings__v8 SELECT * FROM bookings")
        this.db.exec("DROP TABLE bookings")
        this.db.exec("PRAGMA legacy_alter_table = ON")
        this.db.exec("ALTER TABLE bookings__v8 RENAME TO bookings")
        this.db.exec("PRAGMA legacy_alter_table = OFF")
        for (const d of deps) this.db.exec(d.sql)
        const after = (this.db.prepare("SELECT COUNT(*) AS n FROM bookings").get() as { n: number }).n
        if (after !== before) throw new Error(`예약 행 수가 달라요(${before} → ${after})`)
        const broken = this.db.prepare("PRAGMA foreign_key_check").all()
        if (broken.length) throw new Error(`외래키 불일치 ${broken.length}건`)
        this.db.exec("COMMIT")
      } catch (e) {
        this.db.exec("ROLLBACK")
        this.db.exec("PRAGMA legacy_alter_table = OFF")
        throw e
      }
    } finally {
      this.db.exec(`PRAGMA foreign_keys = ${fkWas ? "ON" : "OFF"}`)
    }
  }

  /** 슬롯 점유 규칙: 새 DB는 v7(정원 공유), 기존 DB는 기록된 규칙 그대로(없으면 v6 부분 유일 인덱스 유지) — 기존 DB를 자동으로 바꾸지 않는다 */
  private initOccupancy(fresh: boolean) {
    const cur = (this.db.prepare("SELECT value FROM schema_meta WHERE key = 'booking_occupancy'").get() as { value?: string } | undefined)?.value
    if (fresh) {
      this.db.exec(SQLITE_BOOKING_OCCUPANCY)
      this.db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('booking_occupancy', 'v7-shared')").run()
      return
    }
    // 기존 DB: 기록이 없으면 v6(이미 있는 부분 유일 인덱스) — 아무것도 쓰지 않는다. v7로 바꾼 DB는 트리거가 이미 있다(IF NOT EXISTS로 확인만)
    if (cur === "v7-shared") this.db.exec(SQLITE_BOOKING_OCCUPANCY)
    else if (cur === "exclusive-trigger") this.db.exec(SQLITE_BOOKING_EXCLUSIVE_TRIGGER)
    else this.db.exec(SQLITE_BOOKING_EXCLUSIVE_V6)
  }

  /** 현재 슬롯 점유 규칙(v6-exclusive | v7-shared | exclusive-trigger) */
  bookingOccupancyMode(): string {
    return (this.db.prepare("SELECT value FROM schema_meta WHERE key = 'booking_occupancy'").get() as { value?: string } | undefined)?.value ?? "v6-exclusive"
  }

  /**
   * 정원 공유 켜기(v7-shared) / 되돌리기(exclusive-trigger). 명시 실행 전용(tools/local/applySqliteSharedCapacity.ts). 행은 바꾸지 않는다.
   * 되돌리기는 v6 인덱스를 다시 만들지 않고 같은 규칙의 트리거를 쓴다 — 정원 공유로 생긴 여러 팀 기록(이용 완료·노쇼)이 있어도 언제나 가능.
   */
  setBookingOccupancy(mode: "v7-shared" | "exclusive-trigger"): { from: string; to: string; multiPartySlots: number } {
    const from = this.bookingOccupancyMode()
    const multi = (this.db.prepare("SELECT COUNT(*) AS n FROM (SELECT slot_id FROM bookings WHERE status IN ('PENDING_PAYMENT','CONFIRMED','COMPLETED') GROUP BY slot_id HAVING COUNT(*) > 1)").get() as { n: number }).n
    this.db.exec("BEGIN IMMEDIATE")
    try {
      if (mode === "v7-shared") {
        this.db.exec("DROP INDEX IF EXISTS bookings_slot_occupying_uq")
        this.db.exec(SQLITE_BOOKING_OCCUPANCY)
      } else {
        if (from === "v6-exclusive") throw new Error("정원 공유를 켠 적이 없는 DB예요(v6 인덱스 그대로). 되돌릴 것이 없어요.")
        this.db.exec(SQLITE_BOOKING_EXCLUSIVE_TRIGGER)
      }
      this.db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('booking_occupancy', ?)").run(mode)
      this.db.exec("COMMIT")
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
    this.stmts.clear()
    return { from, to: mode, multiPartySlots: multi }
  }

  private prep(sql: string): StatementSync {
    let s = this.stmts.get(sql)
    if (!s) {
      s = this.db.prepare(sql)
      this.stmts.set(sql, s)
    }
    return s
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  private store(): Store {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this
    const insertSql = (c: CollectionName, row: Record<string, unknown>, verb: string) => {
      const spec = TABLES[c]
      const cols: Array<[string, SqlValue]> = []
      for (const field of Object.keys(spec.cols)) cols.push(...encodeColumns(spec, field, row[field]))
      const sql = `${verb} INTO ${spec.table} (${cols.map(([k]) => `"${k}"`).join(",")}) VALUES (${cols.map(() => "?").join(",")})`
      return { sql, params: cols.map(([, v]) => v), spec }
    }
    const write = (c: CollectionName, row: unknown, verb: string) => {
      const { sql, params, spec } = insertSql(c, row as Record<string, unknown>, verb)
      try {
        self.prep(sql).run(...params)
      } catch (e) {
        mapError(e, spec.table)
      }
    }
    return {
      async insert(c, row) {
        write(c, row, "INSERT")
      },
      async insertIgnore(c, row) {
        const { sql, params, spec } = insertSql(c, row as unknown as Record<string, unknown>, "INSERT")
        try {
          self.prep(sql).run(...params)
          return true
        } catch (e) {
          try {
            mapError(e, spec.table)
          } catch (mapped) {
            if (mapped instanceof ConstraintViolationError && mapped.kind === "UNIQUE") return false
            throw mapped
          }
          return false
        }
      },
      async upsert(c, row) {
        write(c, row, "INSERT OR REPLACE")
      },
      async update(c, where, patch) {
        const spec = TABLES[c]
        const sets: Array<[string, SqlValue]> = []
        for (const [field, value] of Object.entries(patch as Record<string, unknown>)) {
          if (value === undefined) continue
          if (!(field in spec.cols)) throw new Error(`알 수 없는 필드: ${spec.table}.${field}`)
          sets.push(...encodeColumns(spec, field, value))
        }
        if (!sets.length) return 0
        const w = buildWhere(spec, where as Record<string, Cond<unknown>>)
        if (!w.sql) throw new Error("조건 없는 UPDATE 금지")
        const sql = `UPDATE ${spec.table} SET ${sets.map(([k]) => `"${k}" = ?`).join(", ")}${w.sql}`
        try {
          const r = self.prep(sql).run(...sets.map(([, v]) => v), ...w.params)
          return Number(r.changes)
        } catch (e) {
          mapError(e, spec.table)
        }
      },
      async get(c, where) {
        const spec = TABLES[c]
        const w = buildWhere(spec, where as Record<string, Cond<unknown>>)
        const row = self.prep(`SELECT * FROM ${spec.table}${w.sql} LIMIT 1`).get(...w.params) as Record<string, SqlValue> | undefined
        return row ? (decodeRow(spec, row) as never) : null
      },
      async find(c, where, opts) {
        const spec = TABLES[c]
        const w = buildWhere(spec, where as Record<string, Cond<unknown>> | undefined)
        const o = opts as FindOptions<Record<string, unknown>> | undefined
        const order = o?.orderBy?.length ? ` ORDER BY ${o.orderBy.map(([f, d]) => `"${snake(f)}" ${d === "desc" ? "DESC" : "ASC"}`).join(", ")}` : ""
        const limit = o?.limit ? ` LIMIT ${Math.floor(o.limit)}` : ""
        const rows = self.prep(`SELECT * FROM ${spec.table}${w.sql}${order}${limit}`).all(...w.params) as Array<Record<string, SqlValue>>
        return rows.map((r) => decodeRow(spec, r)) as never
      },
      async count(c, where) {
        const spec = TABLES[c]
        const w = buildWhere(spec, where as Record<string, Cond<unknown>> | undefined)
        const row = self.prep(`SELECT COUNT(*) AS n FROM ${spec.table}${w.sql}`).get(...w.params) as { n: number }
        return Number(row.n)
      },
      async remove(c, where) {
        const spec = TABLES[c]
        const w = buildWhere(spec, where as Record<string, Cond<unknown>>)
        if (!w.sql) throw new Error("조건 없는 DELETE 금지")
        const r = self.prep(`DELETE FROM ${spec.table}${w.sql}`).run(...w.params)
        return Number(r.changes)
      },
    }
  }

  tx<T>(fn: (s: Store) => Promise<T>, opts?: { derived?: boolean }): Promise<T> {
    return this.serial(async () => {
      this.db.exec("BEGIN IMMEDIATE")
      try {
        const result = await fn(this.store())
        if (!opts?.derived) this.db.exec("UPDATE sync_state SET version = version + 1 WHERE id = 1")
        this.db.exec("COMMIT")
        return result
      } catch (e) {
        try {
          this.db.exec("ROLLBACK")
        } catch {
          /* 이미 롤백됨 */
        }
        throw e
      }
    })
  }

  read<T>(fn: (s: Store) => Promise<T>): Promise<T> {
    return this.serial(() => fn(this.store()))
  }

  async syncVersion(): Promise<number> {
    const row = this.prep("SELECT version FROM sync_state WHERE id = 1").get() as { version: number }
    return Number(row.version)
  }

  reset(): Promise<void> {
    return this.serial(async () => {
      this.stmts.clear()
      this.db.exec("PRAGMA foreign_keys = OFF")
      for (const t of SQLITE_TABLES_DROP_ORDER) this.db.exec(`DROP TABLE IF EXISTS ${t}`)
      this.db.exec("PRAGMA foreign_keys = ON")
      this.db.exec(SQLITE_SCHEMA)
      this.db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)").run(String(SQLITE_SCHEMA_VERSION))
      // 시드 --reset은 새 DB와 같다 → v7 정원 공유
      this.initOccupancy(true)
      this.db.exec("UPDATE sync_state SET version = version + 1 WHERE id = 1")
    })
  }

  /** 테스트·통합 대조용 원시 SQL 조회(서비스에서는 사용 금지) */
  rawQuery(sql: string, ...params: SqlValue[]): Array<Record<string, SqlValue>> {
    return this.db.prepare(sql).all(...params) as Array<Record<string, SqlValue>>
  }

  async close(): Promise<void> {
    this.db.close()
  }
}

export type { Collections }

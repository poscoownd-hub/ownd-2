// Application logical recovery drill. Public data is never replaced.
// Rebuild from a compressed backup in a new schema, verify, then ROLLBACK.
import assert from "node:assert/strict"
import { createHash, randomUUID } from "node:crypto"
import { readFile, writeFile } from "node:fs/promises"
import { gzipSync, gunzipSync } from "node:zlib"
import { Pool, type PoolClient } from "pg"
import { S3ObjectStorage } from "../../packages/core/src/adapters/s3/s3ObjectStorage.ts"
interface Backup {
  format: "ownd-logical-backup-v1"; createdAt: string; schemaSql: string
  tables: Record<string, Record<string, unknown>[]>
  objects: Array<{ key: string; contentType: string; base64: string; sha256: string }>
  unavailableObjects: string[]
  inaccessibleObjects: Array<{ key: string; error: string }>
}
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const tableHash = (rows: Record<string, unknown>[]) => sha(rows.map(r => JSON.stringify(r)).sort().join("\n"))
const quoted = (name: string) => { assert.match(name, /^[a-z0-9_]+$/); return '"' + name + '"' }
async function rows(client: PoolClient, schema: string, table: string) {
  const result = await client.query("SELECT row_to_json(t) AS row FROM " + quoted(schema) + "." + quoted(table) + " t")
  return result.rows.map(r => r.row) as Record<string, unknown>[]
}
export async function verifyPostgresRecovery() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 5000 })
  const storage = new S3ObjectStorage(process.env.OWND_S3_BUCKET)
  const client = await pool.connect()
  const schema = "ownd_recovery_" + randomUUID().replaceAll("-", "")
  const backup: Backup = { format: "ownd-logical-backup-v1", createdAt: new Date().toISOString(),
    schemaSql: await readFile(new URL("../../packages/core/src/adapters/postgres/schema.sql", import.meta.url), "utf8"),
    tables: {}, objects: [], unavailableObjects: [], inaccessibleObjects: [] }
  const tables = [...backup.schemaSql.matchAll(/CREATE TABLE (\w+)/g)].map(m => m[1]!)
  let restoredRows = 0
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    const actual = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows.map(r => r.tablename)
    assert.deepEqual([...tables].sort(), actual, "live schema drift requires a new backup format before recovery")
    for (const table of tables) backup.tables[table] = await rows(client, "public", table)
    await client.query("COMMIT")
    const refs = new Set<string>()
    for (const row of backup.tables.query_turns ?? []) if (typeof row.raw_text_ref === "string") refs.add(row.raw_text_ref)
    for (const row of backup.tables.reviews ?? []) {
      if (typeof row.body_ref === "string") refs.add(row.body_ref)
      for (const ref of Array.isArray(row.photo_refs) ? row.photo_refs : []) if (typeof ref === "string") refs.add(ref)
    }
    for (const key of refs) {
      const object = await storage.get(key).catch((error: unknown) => {
        const name = (error as { name?: string }).name ?? "UnknownError"
        if (name !== "AccessDenied") throw new Error(`S3 backup reference failed: ${key} (${name})`)
        backup.inaccessibleObjects.push({ key, error: name })
        return undefined
      })
      if (object === undefined) continue
      if (!object) { backup.unavailableObjects.push(key); continue }
      backup.objects.push({ key, contentType: object.contentType, base64: Buffer.from(object.body).toString("base64"), sha256: sha(object.body) })
    }
    const compressed = gzipSync(JSON.stringify(backup))
    assert.ok(compressed.length < 2_000_000, "private invocation backup response limit")
    const restored = JSON.parse(gunzipSync(compressed).toString("utf8")) as Backup
    assert.equal(restored.format, "ownd-logical-backup-v1")
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ")
    await client.query("SET LOCAL statement_timeout='20s'")
    await client.query("SET LOCAL lock_timeout='3s'")
    const publicBefore: Record<string, string> = {}
    for (const table of tables) publicBefore[table] = tableHash(await rows(client, "public", table))
    await client.query("CREATE SCHEMA " + quoted(schema))
    await client.query("SET LOCAL search_path TO " + quoted(schema) + ", pg_catalog")
    // Remove only top-level transaction markers and the initial counter fixture.
    const ddl = restored.schemaSql.replace(/^BEGIN;\s*$/gm, "").replace(/^COMMIT;\s*$/gm, "")
      .replace("INSERT INTO sync_state VALUES (1, 0);", "")
    await client.query(ddl)
    for (const table of tables) {
      const data = restored.tables[table]!
      if (data.length) await client.query("INSERT INTO " + quoted(schema) + "." + quoted(table) +
        " SELECT * FROM json_populate_recordset(NULL::" + quoted(schema) + "." + quoted(table) + ", $1::json)", [JSON.stringify(data)])
      assert.equal(tableHash(await rows(client, schema, table)), tableHash(data), "restored row checksum: " + table)
      assert.equal(tableHash(await rows(client, "public", table)), publicBefore[table], "public table unchanged: " + table)
      restoredRows += data.length
    }
    const constraintCounts = async (namespace: string) => (await client.query(
      "SELECT contype, count(*)::int AS n FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname=$1 GROUP BY contype ORDER BY contype", [namespace])).rows
    assert.deepEqual(await constraintCounts(schema), await constraintCounts("public"))
    const indexCount = async (namespace: string) => Number((await client.query("SELECT count(*) FROM pg_indexes WHERE schemaname=$1", [namespace])).rows[0].count)
    assert.equal(await indexCount(schema), await indexCount("public"))
    const triggerCount = async (namespace: string) => Number((await client.query(
      "SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND NOT t.tgisinternal", [namespace])).rows[0].count)
    assert.equal(await triggerCount(schema), await triggerCount("public"))
    for (const object of restored.objects) assert.equal(sha(Buffer.from(object.base64, "base64")), object.sha256)
    // A synthetic PNG created by our UI test only. Restore identical bytes to its same private S3 key.
    const fixtureKey = "uploads/review-photos/usr_seoyeon/874b1170-a1d2-4c16-a493-f8cf6a56413e.png"
    const fixture = restored.objects.find(o => o.key === fixtureKey)
    assert.ok(fixture, "synthetic S3 recovery fixture must be present")
    const before = await storage.get(fixtureKey)
    assert.ok(before); assert.equal(sha(before.body), fixture.sha256, "do not overwrite a changed object")
    await storage.put({ key: fixtureKey, body: Buffer.from(fixture.base64, "base64"), contentType: fixture.contentType, retentionDays: null })
    const after = await storage.get(fixtureKey)
    assert.ok(after); assert.equal(sha(after.body), fixture.sha256)
    await client.query("ROLLBACK")
    const remaining = await client.query("SELECT 1 FROM pg_namespace WHERE nspname=$1", [schema])
    assert.equal(remaining.rowCount, 0)
    const report = { verifiedAt: new Date().toISOString(), kind: "application-logical-recovery",
      tables: tables.length, restoredRows, allRowHashesMatch: true, constraintsIndexesTriggersMatch: true,
      publicDataUnchanged: true, temporarySchemaRemoved: true, backedUpS3Objects: restored.objects.length,
      unavailableObjects: restored.unavailableObjects.length, syntheticS3RestoreHashMatches: true,
      inaccessibleObjects: restored.inaccessibleObjects,
      allS3ReferencesBackedUp: restored.unavailableObjects.length === 0 && restored.inaccessibleObjects.length === 0,
      backupBytes: compressed.length, backupSha256: sha(compressed) }
    return { report, backupGzipBase64: compressed.toString("base64") }
  } finally {
    await client.query("ROLLBACK").catch(() => {})
    client.release(); await pool.end()
  }
}
// Standalone private-environment entry point. Never print backup contents or credentials.
if (process.argv[1]?.endsWith("verifyPostgresRecovery.ts") || process.argv[1]?.endsWith("verifyPostgresRecovery.js")) {
  const result = await verifyPostgresRecovery()
  const output = process.env.OWND_RECOVERY_OUTPUT ?? "/tmp/ownd-logical-backup.json.gz"
  await writeFile(output, Buffer.from(result.backupGzipBase64, "base64"), { mode: 0o600 })
  console.log(JSON.stringify({ ...result.report, output }))
}

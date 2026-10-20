import test from "node:test"
import assert from "node:assert/strict"
import { encodePostgresFields } from "../src/adapters/postgres/postgresRepository.ts"
import { TABLES, type TableSpec } from "../src/adapters/sql/specs.ts"

test("PostgreSQL JSONB: 종목·편의시설 배열과 운영시간은 JSON으로 전달한다", () => {
  for (const [field, value] of [
    ["sports", ["TENNIS", "FUTSAL"]],
    ["amenities", []],
    ["operatingHours", { "1": { open: "09:00", close: "22:00" } }],
  ] as const) {
    const [, encoded] = encodePostgresFields(TABLES.facilities, field, value)[0]
    assert.equal(typeof encoded, "string")
    assert.deepEqual(JSON.parse(encoded as string), value)
  }
})

test("PostgreSQL JSONB: 원문 문자열·숫자·불리언·null 형식을 보존한다", () => {
  const spec: TableSpec = { table: "test", pk: [], cols: { payload: "json" } }
  for (const value of ["서울 \"테니스\"", 0, false, [null, { nested: [1, 2] }]]) {
    const [, encoded] = encodePostgresFields(spec, "payload", value)[0]
    assert.deepEqual(JSON.parse(encoded as string), value)
  }
  assert.deepEqual(encodePostgresFields(spec, "payload", null), [["payload", null]])
  assert.deepEqual(encodePostgresFields(spec, "payload", undefined), [["payload", null]])
})

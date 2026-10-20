// 실제 PostgreSQL 저장소를 검증한다. 테스트 행은 같은 트랜잭션에서 전부 롤백한다.
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { PostgresRepository } from "../../packages/core/src/adapters/postgres/postgresRepository.ts"
import { SCHEMA_VERSION } from "../../packages/core/src/contract/enums.ts"

const repo = new PostgresRepository({ connectionString: process.env.DATABASE_URL })
const userId = `verify_${randomUUID()}`
const at = new Date().toISOString()
const rollback = new Error("검증 트랜잭션 의도적 롤백")
try {
  await assert.rejects(repo.tx(async s => {
    const user = { userId, displayName: "연결 검증", status: "ACTIVE" as const, createdAt: at, updatedAt: at, createdBy: "connection-verifier", schemaVersion: SCHEMA_VERSION }
    await s.insert("users", user)
    assert.deepEqual(await s.get("users", { userId }), user)
    assert.equal(await s.insertIgnore("users", user), false)
    const profile = { userId, bio: "검증용 임시 행", regionCode: null, favoriteSports: ["TENNIS" as const], avatarRef: null, updatedAt: at }
    await s.insert("userProfiles", profile)
    assert.deepEqual(await s.get("userProfiles", { userId }), profile)
    await s.upsert("userProfiles", { ...profile, favoriteSports: ["FUTSAL"], bio: "업서트" })
    assert.equal((await s.get("userProfiles", { userId }))?.bio, "업서트")
    assert.equal(await s.update("userProfiles", { userId }, { favoriteSports: [], regionCode: "SEOUL_SEONGDONG" }), 1)
    const updated = await s.get("userProfiles", { userId })
    assert.deepEqual(updated?.favoriteSports, [])
    assert.equal(updated?.regionCode, "SEOUL_SEONGDONG")
    assert.equal(await s.count("users", { userId: { in: [userId] } }), 1)
    assert.equal((await s.find("users", { userId }, { limit: 1, orderBy: [["createdAt", "desc"]] })).length, 1)
    assert.equal(await s.remove("userProfiles", { userId }), 1)
    assert.equal(await s.get("userProfiles", { userId }), null)
    throw rollback
  }), error => error === rollback)
  await repo.read(async s => {
    assert.equal(await s.get("users", { userId }), null)
    assert.equal(await s.get("userProfiles", { userId }), null)
  })
  const version = await repo.syncVersion()
  assert.ok(Number.isSafeInteger(version) && version >= 0)
  console.log("PostgreSQL 실제 저장소 검증 통과: 삽입·조회·멱등 삽입·JSONB 배열·업서트·수정·삭제·시각 형식·롤백. 테스트 행은 남기지 않았습니다. 전체 서비스 통합 검증은 별도로 필요합니다.")
} finally {
  await repo.close()
}

// 로컬 SQLite 슬롯 점유 규칙 전환(D14 정원 공유) — 명시 실행 전용. 서버 시작은 기존 DB를 바꾸지 않는다.
//   node tools/local/applySqliteSharedCapacity.ts status
//   node tools/local/applySqliteSharedCapacity.ts apply    --confirm   (v6 부분 유일 인덱스 → v7 트리거)
//   node tools/local/applySqliteSharedCapacity.ts rollback --confirm   (v7 → 단독 트리거: 새 예약만 한 팀, 이미 들어온 팀 유지 — 언제나 가능)
// 대상: 현재 설정의 SQLite(OWND_DATA_DIR/OWND_DB_PATH). 행은 바꾸지 않는다. 실행 전에 DB 파일을 복사해 두는 것을 권장한다.
import { loadConfig } from "../../packages/core/src/config.ts"
import { SqliteRepository } from "../../packages/core/src/adapters/sqlite/sqliteRepository.ts"

const [cmd] = process.argv.slice(2)
const confirm = process.argv.includes("--confirm")
const config = loadConfig()
if (config.store !== "sqlite") throw new Error("SQLite 저장소에서만 써요. PostgreSQL은 관리 작업 apply-reviewed-migration(007)을 쓰세요.")
const repo = new SqliteRepository(config.dbPath)
try {
  if (cmd === "status") console.log(`슬롯 점유 규칙: ${repo.bookingOccupancyMode()} (${config.dbPath})`)
  else if (cmd === "apply" || cmd === "rollback") {
    if (!confirm) throw new Error("DB 구조(인덱스·트리거)를 바꾸는 명령이에요. 백업 후 --confirm을 붙여 직접 실행하세요. 바꾸지 않았어요.")
    const r = repo.setBookingOccupancy(cmd === "apply" ? "v7-shared" : "exclusive-trigger")
    console.log(`슬롯 점유 규칙: ${r.from} → ${r.to} · 유효 예약이 2건 이상인 슬롯 ${r.multiPartySlots}개`)
  } else {
    console.log("명령: status | apply --confirm | rollback --confirm")
    process.exitCode = 2
  }
} finally {
  await repo.close()
}

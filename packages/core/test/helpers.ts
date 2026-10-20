// 테스트용 컨텍스트: 메모리 SQLite + 임시 폴더 객체 저장소 + 개발용 판단기·테스트 PG(웹훅은 서비스 직접 호출)
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SqliteRepository } from "../src/adapters/sqlite/sqliteRepository.ts"
import { LocalFsObjectStorage } from "../src/adapters/dev/localFsObjectStorage.ts"
import { DevRuleJudge } from "../src/adapters/dev/devRuleJudge.ts"
import { DevTestPaymentGateway } from "../src/adapters/dev/devTestPaymentGateway.ts"
import { DictionaryGeocoder } from "../src/adapters/dev/dictionaryGeocoder.ts"
import { AppClock, type Ctx } from "../src/services/context.ts"
import { SCHEMA_VERSION } from "../src/contract/enums.ts"
import { newUuid } from "../src/contract/ids.ts"
import { addDays, toLocalDate } from "../src/domain/time.ts"
import * as facilities from "../src/services/facilities.ts"
import * as bookings from "../src/services/bookings.ts"
import * as accounts from "../src/services/accounts.ts"

export interface TestEnv {
  ctx: Ctx
  repo: SqliteRepository
  pg: DevTestPaymentGateway
  facilityId: string
  spaceId: string
  today: string
}

export async function makeEnv(opts: { dbPath?: string } = {}): Promise<TestEnv> {
  const clock = new AppClock()
  const repo = new SqliteRepository(opts.dbPath ?? ":memory:")
  const pg = new DevTestPaymentGateway({ repo, webhookSecret: "test-secret", clock: () => clock.now() })
  const ctx: Ctx = {
    repo,
    storage: new LocalFsObjectStorage(mkdtempSync(join(tmpdir(), "ownd-test-")), () => clock.now()),
    judge: new DevRuleJudge(),
    pg,
    geocoder: new DictionaryGeocoder(),
    clock,
    config: { platformFeeKrw: 0, bookingHoldMinutes: 10, metricsMinSample: 5, reviewConfidenceThreshold: 0.6, searchRawRetentionDays: 30 },
  }
  pg.webhookSender = async (headers, raw) => {
    await bookings.handlePgWebhook(ctx, headers, raw)
  }
  const at = clock.now().toISOString()
  await repo.tx(async (s) => {
    for (const [userId, displayName] of [
      ["usr_a", "가나다"],
      ["usr_b", "라마바"],
    ])
      await s.insert("users", { userId, displayName, status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "test", schemaVersion: SCHEMA_VERSION })
    await s.insert("operators", { operatorId: "opr_t", displayName: "테스트 사장님", status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "test", schemaVersion: SCHEMA_VERSION })
  })
  const all = { open: "00:00", close: "24:00" }
  const f = await facilities.createFacility(ctx, "opr_t", {
    name: "테스트 테니스장",
    ownership: "PRIVATE",
    address: "서울 성동구",
    regionCode: "SEOUL_SEONGDONG",
    regionLabel: "성동구",
    location: { lat: 37.5446, lng: 127.0447 },
    sports: ["TENNIS"],
    description: "깨끗하게 잘 관리된 코트",
    parkingInfo: "주차 가능",
    amenities: ["PARKING"],
    imageKeys: [],
    externalBookingUrl: null,
    operatingHours: { "0": all, "1": all, "2": all, "3": all, "4": all, "5": all, "6": all },
  })
  const sp = await facilities.createSpace(ctx, "opr_t", f.facilityId, { name: "코트 A", sport: "TENNIS", capacity: 4, indoor: false, attributes: {} })
  const today = toLocalDate(clock.now(), "Asia/Seoul")
  await facilities.generateSlots(ctx, "opr_t", sp.spaceId, {
    fromDate: addDays(today, 1),
    toDate: addDays(today, 3),
    startTimes: ["09:00", "10:00", "11:00", "18:00", "19:00", "20:00"],
    durationMinutes: 60,
    price: { amount: 20000, currency: "KRW" },
  })
  return { ctx, repo, pg, facilityId: f.facilityId, spaceId: sp.spaceId, today }
}

export async function firstAvailableSlot(env: TestEnv, dayOffset = 1, index = 0) {
  const r = await facilities.getSlots(env.ctx, env.facilityId, addDays(env.today, dayOffset))
  return r.slots.filter((s) => s.availability === "AVAILABLE")[index]
}

export async function book(env: TestEnv, userId: string, slot: { slotId: string; currentPrice: { amount: number; currency: "KRW" } | null }) {
  return bookings.createBooking(env.ctx, userId, {
    slotId: slot.slotId,
    partySize: 2,
    expectedPrice: slot.currentPrice!,
    sourceExecutionId: null,
    sourceCandidateId: null,
    channel: "DIRECT",
    idempotencyKey: newUuid(),
  })
}

export async function bookAndPay(env: TestEnv, userId: string, slot: { slotId: string; currentPrice: { amount: number; currency: "KRW" } | null }) {
  const b = await book(env, userId, slot)
  const pay = await bookings.startPayment(env.ctx, userId, b.booking.bookingId, { method: "카드 간편결제", idempotencyKey: newUuid() })
  await env.pg.decide(pay.payment.pgReference!, "APPROVED")
  return { booking: b, pay }
}

export async function session(env: TestEnv, userId: string) {
  return (await accounts.devLoginUser(env.ctx, userId)).session.sessionId
}

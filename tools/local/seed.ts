// 시드: DB 초기화 후 화면 작업용 샘플(소비자 1명 · 사장님 1명 · 시설 1곳)과 오늘(Asia/Seoul)부터 14일치 슬롯을 만든다.
// 실행: npm run seed            (= node tools/local/seed.ts --reset)
//       npm run seed -- --no-activity   (예시 거래 없이 시설·슬롯만)
//       npm run seed -- --with-test-users  (tools/local/integration.ts용 사용자 3명 추가 — 화면 작업용 기본 샘플은 그대로 1명)
//
// 원칙
// - 시설·공간·슬롯·가격은 서비스 함수(createFacility/createSpace/generateSlots)를 그대로 호출해 만든다 → 변경 이력도 실제로 남는다.
// - 지표 숫자·리뷰 평점을 직접 넣지 않는다. 예시 거래(--no-activity가 아니면)는 예약·테스트 결제 서비스를 실제로 호출해 만든다.
// - 사용자 프로필(소개·활동 지역·관심 종목)은 소셜 서비스로 넣는다.
//   피드가 비지 않도록 과거 이용 후기를 "실제 흐름"으로 만든다: 개발용 시계를 과거로 옮겨 슬롯 생성 → 예약 → 테스트 결제 승인
//   → 시계를 이용 종료 뒤로 옮겨 사장님 이용 완료 → 리뷰 서비스 호출. 평점은 리뷰 작성자의 입력값이고 집계는 서버가 원천에서 계산한다.
//   시드가 끝나면 시계를 원복(offset 0)한다. 시드의 시계는 이 프로세스 안에서만 쓰이며 서버 시계와 무관하다.
// - 서버가 떠 있는 동안 실행해도 되지만, 같은 DB 파일을 쓰므로 실행 후 앱을 새로고침하면 된다.

import { rm } from "node:fs/promises"
import { loadConfig } from "../../packages/core/src/config.ts"
import { createContainer } from "../../packages/core/src/container.ts"
import type { FacilityInput } from "../../packages/core/src/contract/api.ts"
import type { OperatingHours } from "../../packages/core/src/contract/entities.ts"
import { SCHEMA_VERSION } from "../../packages/core/src/contract/enums.ts"
import { newUuid } from "../../packages/core/src/contract/ids.ts"
import { addDays, toLocalDate, pad2 } from "../../packages/core/src/domain/time.ts"
import * as facilities from "../../packages/core/src/services/facilities.ts"
import * as bookings from "../../packages/core/src/services/bookings.ts"
import * as reviews from "../../packages/core/src/services/reviews.ts"
import * as social from "../../packages/core/src/services/social.ts"
import { localToUtc } from "../../packages/core/src/domain/time.ts"

const args = new Set(process.argv.slice(2))
const config = loadConfig()
const container = createContainer(config)
const { ctx, devPg } = container

const hours = (open: string, close: string): OperatingHours => ({ "0": { open, close }, "1": { open, close }, "2": { open, close }, "3": { open, close }, "4": { open, close }, "5": { open, close }, "6": { open, close } })
const hourly = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `${pad2(from + i)}:00`)

export const SEED = {
  users: [{ userId: "usr_minsu", displayName: "민수" }],
  profiles: [{ userId: "usr_minsu", bio: "주말엔 무조건 풋살", regionCode: null, favoriteSports: ["FUTSAL"] }],
  operators: [{ operatorId: "opr_futsal_a", displayName: "서울 풋살센터 A 사장님" }],
}

interface SeedFacility {
  facilityId: string
  operatorId: string
  input: FacilityInput
  spaces: Array<{ name: string; sport: string; capacity: number; indoor: boolean; attributes: Record<string, string | number | boolean> }>
  slotHours: [number, number]
  price: number
}

const FACILITY: SeedFacility = {
  facilityId: "fac_futsal_center_a",
  operatorId: "opr_futsal_a",
  input: {
    name: "서울 풋살센터 A",
    ownership: "PRIVATE",
    address: "서울 마포구 월드컵로 240",
    regionCode: "SEOUL_MAPO",
    regionLabel: "마포구 망원동",
    location: { lat: 37.5596, lng: 126.9053 },
    sports: ["FUTSAL"],
    description: "쾌적한 인조잔디 구장에서 즐기는 풋살. 6:6 경기에 적합한 공간입니다.",
    parkingInfo: "건물 앞 주차장 6대 · 이용 고객 2시간 무료",
    amenities: ["PARKING", "LIGHTING", "CHANGING_ROOM"],
    imageKeys: ["/media/images/photo-1546608235-3310a2494cdf.jpg"],
    externalBookingUrl: null,
    operatingHours: hours("08:00", "22:00"),
  },
  spaces: [
    { name: "풋살장 A", sport: "FUTSAL", capacity: 12, indoor: false, attributes: { surface: "인조잔디", format: "6:6" } },
    { name: "풋살장 B", sport: "FUTSAL", capacity: 12, indoor: false, attributes: { surface: "인조잔디", format: "6:6" } },
  ],
  slotHours: [8, 22],
  price: 30000,
}
const USER = SEED.users[0]!.userId
/** tools/local/integration.ts 전용 추가 사용자(--with-test-users) */
const INTEGRATION_USERS = [
  { userId: "usr_yujin", displayName: "유진" },
  { userId: "usr_seoyeon", displayName: "서연" },
  { userId: "usr_jihoon", displayName: "지훈" },
]

async function main() {
  if (args.has("--if-empty")) {
    const occupied = await ctx.repo.read(async s => (await s.count("users")) + (await s.count("operators")) + (await s.count("facilities")))
    if (occupied > 0) throw new Error("기존 데이터가 있어 초기 데이터 등록을 중단합니다. 삭제하지 않습니다.")
  } else if (!args.has("--reset")) {
    console.error("시드는 DB를 초기화합니다. `npm run seed`(= --reset)로 실행해주세요.")
    process.exit(1)
  }
  if (!args.has("--if-empty")) {
    await ctx.repo.reset()
    await rm(config.objectsDir, { recursive: true, force: true })
  }
  const at = ctx.clock.now().toISOString()
  await ctx.repo.tx(async (s) => {
    for (const u of [...SEED.users, ...(args.has("--with-test-users") ? INTEGRATION_USERS : [])]) await s.insert("users", { ...u, status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "seed", schemaVersion: SCHEMA_VERSION })
    for (const o of SEED.operators) await s.insert("operators", { ...o, status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "seed", schemaVersion: SCHEMA_VERSION })
  })

  const today = toLocalDate(ctx.clock.now(), "Asia/Seoul")
  const lastDay = addDays(today, 13)
  let slotCount = 0
  const f = FACILITY
  await facilities.createFacility(ctx, f.operatorId, f.input, { facilityId: f.facilityId }) // OWNER 멤버십도 만든다
  for (const sp of f.spaces) {
    const space = await facilities.createSpace(ctx, f.operatorId, f.facilityId, sp)
    const r = await facilities.generateSlots(ctx, f.operatorId, space.spaceId, {
      fromDate: today,
      toDate: lastDay,
      startTimes: hourly(f.slotHours[0], f.slotHours[1]),
      durationMinutes: 60,
      price: { amount: f.price, currency: "KRW" },
    })
    slotCount += r.created.length
  }
  for (const p of SEED.profiles) await social.updateMyProfile(ctx, p.userId, { bio: p.bio, regionCode: p.regionCode, favoriteSports: p.favoriteSports })

  let activity = 0
  let pastReviews = 0
  if (!args.has("--no-activity") && devPg) {
    useDirectWebhook()
    try {
      pastReviews = await seedPastVisits()
    } finally {
      ctx.clock.offsetMs = 0 // 시계 원복
    }
    activity = await seedActivity()
  }
  console.log(`시드 완료: 기준일 ${today}~${lastDay} (Asia/Seoul)`)
  console.log(`  소비자 ${USER}, 사장님 ${f.operatorId}, 시설 ${f.input.name}(공간 ${f.spaces.length}개), 슬롯 ${slotCount}개`)
  console.log(`  예시 예약(서비스 호출로 생성): 확정·승인 대기 ${activity}건${args.has("--no-activity") ? " (--no-activity)" : ""}, 과거 이용 후기 ${pastReviews}건 + 이용 확인 대기 1건`)
  console.log(`  저장소: ${config.store === "postgres" ? "PostgreSQL" : config.dbPath}`)
  await ctx.repo.close()
}

/** 시드 프로세스에서는 서버 없이 웹훅을 서비스로 직접 처리한다(서명 검증·재조회는 그대로) */
function useDirectWebhook() {
  devPg!.webhookSender = async (headers, raw) => {
    await bookings.handlePgWebhook(ctx, headers, raw)
  }
}

/** 개발용 시계를 특정 시각으로 이동(이 프로세스 안에서만) */
function setClock(at: number) {
  ctx.clock.offsetMs = at - Date.now()
}

/**
 * 과거 방문(피드·리뷰·이용 확인 화면 원천). 각 항목:
 * 시계를 이용일 이틀 전으로 → 사장님 슬롯 생성(그날 1개) → 소비자 예약·확정
 * → 시계를 이용 종료 30분 뒤로 → 사장님 이용 완료 → 시계를 그날 밤으로 → 소비자 리뷰 서비스 호출.
 * review=null 이면 이용 확인을 하지 않은 확정 예약으로 남긴다(사장님 '이용 확인 필요' 확인용).
 */
const PAST_VISITS: Array<{ daysAgo: number; time: string; party: number; review: { rating: number; tags: string[]; body: string } | null }> = [
  { daysAgo: 4, time: "20:00", party: 12, review: { rating: 4, tags: ["가격이 합리적이에요", "다시 방문하고 싶어요"], body: "6:6 하기 딱 맞는 크기예요. 탈의실이 조금 좁았지만 전반적으로 만족해요." } },
  { daysAgo: 1, time: "21:00", party: 8, review: null },
]

async function seedPastVisits(): Promise<number> {
  const realToday = toLocalDate(new Date(), "Asia/Seoul")
  let made = 0
  const f = FACILITY
  for (const v of PAST_VISITS) {
    const date = addDays(realToday, -v.daysAgo)
    const startsAt = Date.parse(localToUtc(date, v.time, "Asia/Seoul"))
    // 1) 이용일 이틀 전: 사장님이 그날 슬롯을 만들고 소비자가 예약·결제
    setClock(startsAt - 2 * 86400000)
    const spaces = await facilities.ownerSpaces(ctx, f.operatorId, f.facilityId)
    const gen = await facilities.generateSlots(ctx, f.operatorId, spaces[0].spaceId, {
      fromDate: date,
      toDate: date,
      startTimes: [v.time],
      durationMinutes: 60,
      price: { amount: f.price, currency: "KRW" },
    })
    const slot = gen.created[0]
    if (!slot) throw new Error(`과거 슬롯 생성 실패: ${f.facilityId} ${date} ${v.time} (${gen.skipped.map((x) => x.reason).join(", ")})`)
    const b = await bookings.createBooking(ctx, USER, {
      slotId: slot.slotId,
      partySize: Math.min(v.party, slot.capacity),
      expectedPrice: slot.currentPrice!,
      sourceExecutionId: null,
      sourceCandidateId: null,
      channel: "DIRECT",
      idempotencyKey: newUuid(),
    })
    await confirmBooking(USER, b.booking.bookingId, f.operatorId)
    if (!v.review) continue
    // 2) 이용 종료 30분 뒤: 사장님 이용 완료 확인(결제 완료 ≠ 이용 완료)
    setClock(Date.parse(slot.endsAt) + 30 * 60000)
    await bookings.recordUsage(ctx, f.operatorId, b.booking.bookingId, "COMPLETED")
    // 3) 그날 저녁: 이용자가 리뷰 서비스로 후기 작성(판단은 개발용 판단기가 별도 저장)
    setClock(Date.parse(slot.endsAt) + 3 * 3600000)
    await reviews.createReview(ctx, USER, b.booking.bookingId, { ...v.review, idempotencyKey: newUuid() })
    made++
  }
  return made
}

/** 예약 확정: 승인제(기본)는 사장님 승인, 결제 방식은 테스트 PG 결제 승인 — 서비스 흐름 그대로 */
async function confirmBooking(userId: string, bookingId: string, operatorId: string) {
  if (bookings.bookingFlowOf(ctx) === "approval") {
    await bookings.approveBooking(ctx, operatorId, bookingId)
    return
  }
  const pay = await bookings.startPayment(ctx, userId, bookingId, { method: "카드 간편결제", idempotencyKey: newUuid() })
  await devPg!.decide(pay.payment.pgReference!, "APPROVED")
}

/** 예시 예약: 가까운 저녁 가용 슬롯 2개를 실제 예약 흐름으로 — 하나는 확정(승인제: 사장님 승인 / 결제: 테스트 결제), 하나는 승인 대기로 남긴다 */
async function seedActivity(): Promise<number> {
  const today = toLocalDate(ctx.clock.now(), "Asia/Seoul")
  const plan = [{ party: 10, approve: true }, { party: 8, approve: false }]
  let done = 0
  for (let d = 0; d < 3 && done < plan.length; d++) {
    const slots = await facilities.getSlots(ctx, FACILITY.facilityId, addDays(today, d))
    const avail = slots.slots.filter((x) => x.availability === "AVAILABLE" && Number(x.startsAt.slice(11, 13)) >= 9) // 18시(KST) 이후
    for (const slot of avail.slice(-(plan.length - done))) {
      const p = plan[done]!
      const b = await bookings.createBooking(ctx, USER, { slotId: slot.slotId, partySize: p.party, expectedPrice: slot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
      if (p.approve) await confirmBooking(USER, b.booking.bookingId, FACILITY.operatorId)
      done++
    }
  }
  return done
}

main().catch(async (e) => {
  console.error("시드 실패:", e)
  await ctx.repo.close().catch(() => undefined)
  process.exit(1)
})

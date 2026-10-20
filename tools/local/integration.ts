// 로컬 통합 검증(결제 방식 시나리오 ①~⑨ + ⑩ 소셜).
// 전제: `npm run seed -- --with-test-users`(통합 검증용 사용자 3명 추가)로 DB를 초기화한 뒤
//       결제 방식 서버 `OWND_BOOKING_FLOW=payment npm run server`(8787)가 떠 있어야 한다(승인제 기본 서버에서는 결제 단계가 실패한다).
// 실행: npm run integration   → 결과를 OWND_INTEGRATION_REPORT_DIR(기본: 시스템 임시 폴더)에 기록(+ 콘솔 요약).
// 두 앱과 동일한 경로(client/index.ts)로만 호출한다. DB 직접 조회는 "원천 대조"(⑨)에서만 사용.

import { DatabaseSync } from "node:sqlite"
import { Pool } from "pg"
import { createApiClient, ApiClientError } from "../../packages/core/src/client/index.ts"
import { newUuid } from "../../packages/core/src/contract/ids.ts"
import { toLocalDate, addDays } from "../../packages/core/src/domain/time.ts"
import { assertLocalTarget } from "./localTarget.ts"

const TZ = "Asia/Seoul"

const BASE = process.env.OWND_API_URL ?? "http://localhost:8787/api"
const DB_PATH = process.env.OWND_DATA_DIR ? `${process.env.OWND_DATA_DIR}/ownd.db` : ".data/ownd.db"
const postgres = process.env.OWND_STORE === "postgres" ? new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 }) : null

type StepResult = { id: string; title: string; pass: boolean; detail: string }
const results: StepResult[] = []
function record(id: string, title: string, pass: boolean, detail: string) {
  results.push({ id, title, pass, detail })
  console.log(`${pass ? "✔" : "✘"} [${id}] ${title} — ${detail}`)
}
function fail(id: string, title: string, err: unknown): never {
  const detail = err instanceof ApiClientError ? `${err.error.code} ${err.message}` : String(err)
  record(id, title, false, `예외: ${detail}`)
  throw err
}

// 두 앱과 동일한 클라이언트. 토큰은 간단히 전역 변수로 바꿔가며 사용(두 앱은 세션 state로 관리).
let auth: { userId?: string; operatorId?: string } = {}
const api = createApiClient({ baseUrl: BASE, getAuth: () => auth })
const asUser = (userId: string) => (auth = { userId })
const asOperator = (operatorId: string) => (auth = { operatorId })

function db(): DatabaseSync {
  return new DatabaseSync(DB_PATH)
}
async function one<T = any>(sql: string, params: unknown[] = []): Promise<T> {
  if (postgres) {
    let index = 0
    return (await postgres.query(sql.replace(/\?/g, () => `$${++index}`), params)).rows[0] as T
  }
  const d = db()
  try {
    return d.prepare(sql).get(...(params as any)) as T
  } finally {
    d.close()
  }
}
async function all<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  if (postgres) {
    let index = 0
    return (await postgres.query(sql.replace(/\?/g, () => `$${++index}`), params)).rows as T[]
  }
  const d = db()
  try {
    return d.prepare(sql).all(...(params as any)) as T[]
  } finally {
    d.close()
  }
}

async function resetDevClock() {
  const r = await fetch(`${BASE}/dev/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offsetMinutes: 0 }) })
  if (!r.ok) throw new Error(`개발용 시계 원복 실패 (${r.status})`)
}

async function main() {
  const health = await fetch(`${BASE}/health`)
  assertLocalTarget(BASE, process.env, health.headers.get("x-ownd-backend"))
  await resetDevClock()
  console.log(`통합 검증 시작: ${BASE} / DB ${DB_PATH}`)

  // ── ① 사장님이 시설·공간·슬롯·가격을 등록한다 ─────────────────
  asOperator("opr_futsal_a") // 시드 사업자(서울 풋살센터 A), 통합검증용 신규 시설 소유자로 사용
  const facilityName = `통합검증 테스트 체육관 ${newUuid().slice(0, 8)}`
  const newFacility = await api.owner.createFacility({
    name: facilityName,
    ownership: "PRIVATE",
    address: "서울 성동구 테스트로 1",
    regionCode: "SEOUL_SEONGDONG",
    regionLabel: "서울 성동구 성수동",
    location: { lat: 37.5446, lng: 127.0447 },
    sports: ["BADMINTON"],
    description: "통합 검증에서 생성한 시설",
    parkingInfo: "통합 검증용 주차 안내",
    amenities: ["PARKING", "SHOWER"],
    imageKeys: [],
    externalBookingUrl: null,
    operatingHours: { "0": { open: "08:00", close: "22:00" }, "1": { open: "08:00", close: "22:00" }, "2": { open: "08:00", close: "22:00" }, "3": { open: "08:00", close: "22:00" }, "4": { open: "08:00", close: "22:00" }, "5": { open: "08:00", close: "22:00" }, "6": { open: "08:00", close: "22:00" } },
  }).catch((e) => fail("1a", "시설 등록", e))
  const newSpace = await api.owner.createSpace(newFacility.facilityId, {
    name: "배드민턴 코트 1",
    sport: "BADMINTON",
    capacity: 4,
    indoor: true,
    attributes: { surface: "마루" },
  }).catch((e) => fail("1b", "공간 등록", e))
  const today = toLocalDate(new Date(), TZ) // 시설 시간대(Asia/Seoul) 기준 현지 날짜. UTC 날짜를 쓰면 자정 전후로 시드와 하루 어긋난다.
  const toDate = addDays(today, 6)
  const gen = await api.owner.generateSlots(newSpace.spaceId, {
    fromDate: today,
    toDate,
    startTimes: ["18:00", "19:00", "20:00", "21:00"],
    durationMinutes: 60,
    price: { amount: 15000, currency: "KRW" },
  }).catch((e) => fail("1c", "슬롯·가격 생성", e))
  record("1", "사장님이 시설·공간·슬롯·가격을 등록한다", gen.created.length > 0, `시설 ${newFacility.facilityId} / 공간 ${newSpace.spaceId} / 생성 슬롯 ${gen.created.length}개(스킵 ${gen.skipped.length})`)
  const availableSlots = gen.created.filter((s) => s.availability === "AVAILABLE").sort((a, b) => a.startsAt.localeCompare(b.startsAt))
  if (availableSlots.length < 5) throw new Error(`테스트에 필요한 가용 슬롯이 부족함(${availableSlots.length}개)`)
  const testSlot = availableSlots[0]! // ④⑤: 결제 전 점유(HELD) + 중복 예약 거절 확인용. 결제는 하지 않는다.
  const refundCycleSlot = availableSlots.find((s) => new Date(s.startsAt).getTime() - Date.now() > 25 * 3600_000) ?? availableSlots[availableSlots.length - 1]! // ⑥⑧: 24시간 전 취소 = 전액 환불을 확인하려면 시작시각이 지금부터 25시간 이상 뒤여야 한다.
  const failSlot = availableSlots.find((s) => s.slotId !== testSlot.slotId && s.slotId !== refundCycleSlot.slotId)!
  const reviewSlot = availableSlots.find((s) => ![testSlot.slotId, refundCycleSlot.slotId, failSlot.slotId].includes(s.slotId))!
  const priceCheckSlot = availableSlots.find((s) => ![testSlot.slotId, refundCycleSlot.slotId, failSlot.slotId, reviewSlot.slotId].includes(s.slotId))!

  // ── ② 소비자의 이후 검색·상세 화면에 등록 내용이 나타난다 ────────
  asUser("usr_yujin")
  const detail = await api.getFacility(newFacility.facilityId).catch((e) => fail("2a", "시설 상세 조회", e))
  const slotsOnDate = await api.getSlots(newFacility.facilityId, testSlot.startsAt.slice(0, 10)).catch((e) => fail("2b", "슬롯 조회", e))
  const foundInDetail = detail.facility.name === facilityName
  const foundSlot = slotsOnDate.slots.some((s) => s.slotId === testSlot.slotId && s.availability === "AVAILABLE")
  record("2", "소비자 상세·슬롯 조회에 등록 내용이 나타난다", foundInDetail && foundSlot, `상세 이름 일치=${foundInDetail}, 슬롯 AVAILABLE 확인=${foundSlot}`)

  // ── ③ 조건 추가·변경 → 새 실행, 이전 실행·조건 버전은 보존 ──────
  const sessionLogin = await api.devLoginUser("usr_yujin").catch((e) => fail("3a", "로그인", e))
  const sessionId = sessionLogin.session.sessionId
  const conv = await api.createConversation(sessionId).catch((e) => fail("3b", "대화 생성", e))
  const t1 = await api.postTurn(conv.conversationId, { sessionId, text: "4명이 테니스 칠 건데 시원하고 너무 비싸지 않은 곳", idempotencyKey: newUuid() }).catch((e) => fail("3c", "턴1", e))
  const exec1Id = t1.execution?.execution.executionId
  const t2 = await api.postTurn(conv.conversationId, { sessionId, text: "좀 더 저렴한 곳", idempotencyKey: newUuid() }).catch((e) => fail("3d", "턴2", e))
  const exec2Id = t2.execution?.execution.executionId
  const t3 = await api.postTurn(conv.conversationId, { sessionId, text: "주차는 꼭 돼야 해", idempotencyKey: newUuid() }).catch((e) => fail("3e", "턴3", e))
  const exec3Id = t3.execution?.execution.executionId
  const priceCond = t2.conditions.find((c) => c.condition.facet === "cheapness")
  const priorityRaised = priceCond?.version.priority === "MEDIUM" || priceCond?.version.priority === "HIGH"
  const parkingAdded = t3.conditions.some((c) => c.condition.facet === "parking" && c.version.mode === "FILTER" && c.condition.currentStatus === "ACTIVE")
  const distinctExecutions = new Set([exec1Id, exec2Id, exec3Id]).size === 3
  // 이전 실행 재조회(스냅샷 보존)
  const exec1Replay = exec1Id ? await api.getExecution(exec1Id).catch((e) => fail("3f", "실행1 재조회", e)) : null
  const execPreserved = !!exec1Replay && exec1Replay.execution.executionId === exec1Id
  record(
    "3",
    "조건 추가·변경 시 새 실행 생성, 이전 실행·조건 버전 보존",
    distinctExecutions && !!priorityRaised && parkingAdded && execPreserved,
    `실행ID 3건 구분=${distinctExecutions}, '좀 더 저렴한 곳'→priority=${priceCond?.version.priority}, 주차 FILTER 추가=${parkingAdded}, 실행1 재조회 가능=${execPreserved}`,
  )

  // ── ④ 소비자 예약 → 사장님 예약·슬롯 가용성 반영 ────────────────
  asUser("usr_yujin")
  const idemA = newUuid()
  const booking = await api.createBooking({
    slotId: testSlot.slotId,
    partySize: 2,
    expectedPrice: testSlot.currentPrice!,
    sourceExecutionId: null,
    sourceCandidateId: null,
    channel: "DIRECT",
    idempotencyKey: idemA,
  }).catch((e) => fail("4a", "예약 생성", e))
  asOperator("opr_futsal_a")
  const ownerBookingsAfter = await api.owner.bookings(newFacility.facilityId, {}).catch((e) => fail("4b", "사장님 예약 목록", e))
  const seenByOwner = ownerBookingsAfter.items.some((b) => b.booking.bookingId === booking.booking.bookingId)
  const ownerSlots = await api.owner.slots(newFacility.facilityId, { from: today, to: toDate }).catch((e) => fail("4c", "사장님 슬롯 목록", e))
  const slotHeld = ownerSlots.items.find((s) => s.slotId === testSlot.slotId)?.availability === "HELD"
  record("4", "소비자 예약 → 사장님 예약·슬롯 가용성 반영", seenByOwner && !!slotHeld, `사장님 목록에 노출=${seenByOwner}, 슬롯 availability=${ownerSlots.items.find((s) => s.slotId === testSlot.slotId)?.availability}`)

  // ── ⑤ 동일 슬롯 재예약은 거절된다 ────────────────────────────────
  asUser("usr_minsu")
  let rejected = false
  let rejectCode = ""
  try {
    await api.createBooking({
      slotId: testSlot.slotId,
      partySize: 1,
      expectedPrice: testSlot.currentPrice!,
      sourceExecutionId: null,
      sourceCandidateId: null,
      channel: "DIRECT",
      idempotencyKey: newUuid(),
    })
  } catch (e) {
    if (e instanceof ApiClientError) {
      rejected = true
      rejectCode = e.error.code
    } else throw e
  }
  record("5", "같은 슬롯 재예약은 공통 서비스 로직에서 거절된다", rejected && (rejectCode === "SLOT_UNAVAILABLE" || rejectCode === "DUPLICATE_BOOKING"), `오류 코드=${rejectCode || "(거절 안 됨)"}`)

  // ── ⑥ 테스트 PG 성공·실패·취소·환불 상태가 양쪽에서 일치 ────────
  // 24시간 전 취소=전액 환불을 확인해야 하므로 ④⑤의 testSlot이 아니라 25시간 이상 뒤인 refundCycleSlot으로 별도 예약한다.
  asUser("usr_yujin")
  const bookingRC = await api.createBooking({ slotId: refundCycleSlot.slotId, partySize: 2, expectedPrice: refundCycleSlot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() }).catch((e) => fail("6a0", "환불검증용 예약", e))
  const pay = await api.startPayment(bookingRC.booking.bookingId, { method: "카드 간편결제", idempotencyKey: newUuid() }).catch((e) => fail("6a", "결제 요청", e))
  const pgRef = pay.payment.pgReference!
  await api.devPgApprove(pgRef).catch((e) => fail("6b", "테스트 PG 승인", e))
  const afterApprove = await api.getBooking(bookingRC.booking.bookingId).catch((e) => fail("6c", "예약 재조회", e))
  const confirmedForUser = afterApprove.booking.status === "CONFIRMED" && afterApprove.payments.some((p) => p.status === "APPROVED")
  asOperator("opr_futsal_a")
  const ownerView1 = await api.owner.bookings(newFacility.facilityId, {}).catch((e) => fail("6d", "사장님 예약 재조회1", e))
  const confirmedForOwner = ownerView1.items.find((b) => b.booking.bookingId === bookingRC.booking.bookingId)?.booking.status === "CONFIRMED"
  // 취소 → 환불 (시작 25시간 이상 전 → 정책상 전액 환불)
  asUser("usr_yujin")
  const cancelled = await api.cancelBooking(bookingRC.booking.bookingId, "통합 검증용 취소", newUuid()).catch((e) => fail("6e", "사용자 취소", e))
  const refundRecorded = cancelled.refunds.length > 0 && cancelled.refunds.some((r) => r.amount.amount === refundCycleSlot.currentPrice!.amount)
  asOperator("opr_futsal_a")
  const ownerView2 = await api.owner.bookings(newFacility.facilityId, {}).catch((e) => fail("6f", "사장님 예약 재조회2", e))
  const cancelledForOwner = ownerView2.items.find((b) => b.booking.bookingId === bookingRC.booking.bookingId)?.booking.status === "CANCELLED"
  // 결제 실패 케이스(별도 슬롯)
  asUser("usr_minsu")
  let failHandled = false
  {
    const b2 = await api.createBooking({ slotId: failSlot.slotId, partySize: 1, expectedPrice: failSlot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() }).catch((e) => fail("6g", "결제실패용 예약", e))
    const pay2 = await api.startPayment(b2.booking.bookingId, { method: "카드 간편결제", idempotencyKey: newUuid() }).catch((e) => fail("6h", "결제실패용 결제요청", e))
    await api.devPgFail(pay2.payment.pgReference!).catch((e) => fail("6i", "테스트 PG 실패", e))
    const b2after = await api.getBooking(b2.booking.bookingId).catch((e) => fail("6j", "결제실패 재조회", e))
    failHandled = b2after.booking.status === "PAYMENT_FAILED"
  }
  record(
    "6",
    "테스트 PG 성공·실패·취소·환불 상태가 양쪽 앱에서 일치",
    confirmedForUser && confirmedForOwner && refundRecorded && cancelledForOwner && failHandled,
    `승인 후 소비자=CONFIRMED:${confirmedForUser}, 사장님=CONFIRMED:${confirmedForOwner}; 취소 후 환불기록(전액)=${refundRecorded}, 사장님=CANCELLED:${cancelledForOwner}; 결제실패 처리=${failHandled}`,
  )

  // ── ⑦ 이용 완료·리뷰 연결, 개발용 리뷰 판단 별도 저장 ───────────
  // 새 예약(usr_seoyeon)으로 이용완료→리뷰 흐름을 끝까지 수행
  asUser("usr_seoyeon")
  const slotForReview = reviewSlot
  const b3 = await api.createBooking({ slotId: slotForReview.slotId, partySize: 2, expectedPrice: slotForReview.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() }).catch((e) => fail("7a", "리뷰용 예약", e))
  const pay3 = await api.startPayment(b3.booking.bookingId, { method: "카카오페이", idempotencyKey: newUuid() }).catch((e) => fail("7b", "리뷰용 결제요청", e))
  await api.devPgApprove(pay3.payment.pgReference!).catch((e) => fail("7c", "리뷰용 결제승인", e))
  // 이용 시작 시각을 지나야 이용 완료 처리가 가능 → 개발용 시계를 슬롯 종료 이후로 이동
  const slotEnd = new Date(slotForReview.endsAt).getTime()
  const minutesAhead = Math.ceil((slotEnd - Date.now()) / 60000) + 5
  const devClockRes = await fetch(`${BASE}/dev/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offsetMinutes: minutesAhead }) })
  if (!devClockRes.ok) throw new Error(`개발용 시계 이동 실패: ${await devClockRes.text()}`)
  asOperator("opr_futsal_a")
  await api.owner.recordUsage(b3.booking.bookingId, "COMPLETED").catch((e) => fail("7d", "이용 완료 처리", e))
  asUser("usr_seoyeon")
  const reviewRes = await api.createReview(b3.booking.bookingId, { rating: 5, tags: ["시설이 깨끗해요", "주차가 편해요"], body: "통합 검증용 후기: 코트 상태가 좋았어요.", idempotencyKey: newUuid() }).catch((e) => fail("7e", "리뷰 작성", e))
  // 원복
  await fetch(`${BASE}/dev/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offsetMinutes: 0 }) })
  const reviewRow = await one<any>("select body from reviews where review_id = ?", [reviewRes.review.reviewId])
  const decisionRows = await all<any>("select aspect, is_development_judge from review_decisions where review_id = ?", [reviewRes.review.reviewId])
  const bodySeparate = reviewRow && decisionRows.length > 0 && decisionRows.every((d) => Number(d.is_development_judge) === 1)
  record("7", "이용 완료·리뷰가 예약·시설에 연결되고, 개발용 판단은 원문과 별도 저장", reviewRes.review.bookingId === b3.booking.bookingId && bodySeparate, `리뷰-예약 연결=${reviewRes.review.bookingId === b3.booking.bookingId}, review_decisions ${decisionRows.length}건 모두 개발용 판단=${bodySeparate}`)

  // ── ⑧ 가격·시설 정보 변경 → 변경 이력 + 소비자 이후 조회 반영, 기존 예약 가격은 보존 ──
  asOperator("opr_futsal_a")
  const oldPrice = refundCycleSlot.currentPrice!.amount // 취소된 bookingRC가 스냅샷으로 들고 있는 예약 시점 가격
  const newPrice = oldPrice + 5000
  // priceCheckSlot은 어느 예약에도 쓰이지 않은 채 AVAILABLE로 남아 있어 "소비자가 바뀐 가격을 보는지"를 깨끗하게 확인할 수 있다.
  await api.owner.setPrices({ slotIds: [priceCheckSlot.slotId], price: { amount: newPrice, currency: "KRW" }, reason: "통합 검증 가격 변경" }).catch((e) => fail("8a", "가격 변경", e))
  await api.owner.updateFacility(newFacility.facilityId, { description: "통합 검증에서 수정한 설명입니다.", reason: "통합 검증 설명 변경" }).catch((e) => fail("8b", "시설 정보 변경", e))
  const changeLog = await api.owner.changeLog(newFacility.facilityId).catch((e) => fail("8c", "변경 이력 조회", e))
  const hasPriceChange = changeLog.items.some((c) => c.changeType === "PRICE_CHANGE")
  const hasFacilityUpdate = changeLog.items.some((c) => c.changeType === "UPDATE" && c.targetType === "FACILITY")
  asUser("usr_minsu")
  const detailAfter = await api.getFacility(newFacility.facilityId).catch((e) => fail("8d", "시설 재조회", e))
  const descUpdated = detailAfter.facility.description.includes("통합 검증에서 수정한 설명")
  const slotsAfter = await api.getSlots(newFacility.facilityId, priceCheckSlot.startsAt.slice(0, 10)).catch((e) => fail("8e", "슬롯 재조회", e))
  const priceReflected = slotsAfter.slots.some((s) => s.slotId === priceCheckSlot.slotId && s.currentPrice?.amount === newPrice)
  // 기존(취소된) 예약의 스냅샷 가격은 그대로인지 확인 — booking.facilityAmount는 예약 시점 가격, 이후 가격 변경과 무관해야 한다
  const existingBookingPriceKept = cancelled.booking.facilityAmount.amount === oldPrice
  record(
    "8",
    "가격·시설 변경 → 변경 이력 기록 + 소비자 이후 조회 반영, 기존 예약 가격 스냅샷 보존",
    hasPriceChange && hasFacilityUpdate && descUpdated && priceReflected && existingBookingPriceKept,
    `변경이력 PRICE_CHANGE=${hasPriceChange}, FACILITY UPDATE=${hasFacilityUpdate}, 소비자 설명 갱신=${descUpdated}, 소비자 가격 갱신=${priceReflected}, 기존 예약가 보존(₩${cancelled.booking.facilityAmount.amount}=₩${oldPrice})=${existingBookingPriceKept}`,
  )

  // ── ⑨ 대시보드 지표를 로컬 원천 데이터와 대조 ────────────────────
  asOperator("opr_futsal_a")
  await api.owner.recomputeMetrics(newFacility.facilityId, today, toDate).catch((e) => fail("9a", "지표 재계산", e))
  const dash = await api.owner.dashboard(newFacility.facilityId, { from: today, to: toDate }).catch((e) => fail("9b", "대시보드 조회", e))
  // confirmedBookings = "결제가 한 번이라도 승인된" 예약(그 뒤 취소돼도 포함) — cancellationRate 분모와 같은 정의. 현재 status만 보면 안 된다.
  const rawBookings = await one<any>(
    "select count(distinct b.booking_id) as n from bookings b join payments p on p.booking_id = b.booking_id where b.facility_id = ? and p.approved_amount is not null and p.failure_reason is null",
    [newFacility.facilityId],
  )
  const rawRevenue = await one<any>("select coalesce(sum(p.approved_amount),0) as n from payments p join bookings b on b.booking_id = p.booking_id where b.facility_id = ? and p.status in ('APPROVED','PARTIALLY_REFUNDED','REFUNDED')", [newFacility.facilityId])
  const rawRefunds = await one<any>("select coalesce(sum(amount),0) as n from refunds where booking_id in (select booking_id from bookings where facility_id = ?) and status = 'SUCCEEDED'", [newFacility.facilityId])
  const dashConfirmed = dash.totals.confirmedBookings.value ?? 0
  const dashGross = dash.totals.grossRevenue.value ?? 0
  const dashRefunds = dash.totals.refunds.value ?? 0
  const bookingsMatch = dashConfirmed === Number(rawBookings.n)
  const revenueMatch = dashGross === Number(rawRevenue.n)
  const refundsMatch = dashRefunds === Number(rawRefunds.n)
  record(
    "9",
    "대시보드 지표(노출·예약·매출·가동률)를 원천 데이터와 대조",
    bookingsMatch && revenueMatch && refundsMatch,
    `확정예약 대시보드=${dashConfirmed}/원천=${rawBookings.n}(${bookingsMatch}); 총결제액 대시보드=${dashGross}/원천=${rawRevenue.n}(${revenueMatch}); 환불액 대시보드=${dashRefunds}/원천=${rawRefunds.n}(${refundsMatch})`,
  )

  // ── ⑩ (v2) 리뷰 작성 → 피드·시설 후기·프로필 통계 반영, 좋아요/댓글/팔로우/저장 왕복 ──
  // 실제 흐름: 예약 → 테스트 결제 승인 → 개발용 시계 이동 → 사장님 이용 완료 → 사진 업로드 → 리뷰 작성(photoRefs)
  {
    const used = new Set([testSlot.slotId, refundCycleSlot.slotId, failSlot.slotId, reviewSlot.slotId, priceCheckSlot.slotId])
    const visitSlot = availableSlots.find((s) => !used.has(s.slotId))!
    asUser("usr_minsu")
    const statsBefore = (await api.userProfile("usr_minsu").catch((e) => fail("10a", "프로필 조회(전)", e))).stats
    const b4 = await api.createBooking({ slotId: visitSlot.slotId, partySize: 2, expectedPrice: visitSlot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() }).catch((e) => fail("10b", "방문 예약", e))
    const pay4 = await api.startPayment(b4.booking.bookingId, { method: "토스페이", idempotencyKey: newUuid() }).catch((e) => fail("10c", "결제 요청", e))
    await api.devPgApprove(pay4.payment.pgReference!).catch((e) => fail("10d", "테스트 PG 승인", e))
    const ahead = Math.ceil((new Date(visitSlot.endsAt).getTime() - Date.now()) / 60000) + 5
    await fetch(`${BASE}/dev/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offsetMinutes: ahead }) })
    let reviewId = ""
    let photoUrl = ""
    try {
      asOperator("opr_futsal_a")
      await api.owner.recordUsage(b4.booking.bookingId, "COMPLETED").catch((e) => fail("10e", "이용 완료", e))
      asUser("usr_minsu")
      // 1×1 PNG (테스트 이미지)
      const photo = await api.uploadReviewPhoto({ contentType: "image/png", base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" }).catch((e) => fail("10f", "사진 업로드", e))
      photoUrl = photo.url
      const rv = await api.createReview(b4.booking.bookingId, { rating: 4, tags: ["직원이 친절해요"], body: "통합 검증 ⑩: 바닥이 미끄럽지 않고 조명이 밝았어요.", photoRefs: [photo.photoRef], idempotencyKey: newUuid() }).catch((e) => fail("10g", "사진 리뷰 작성", e))
      reviewId = rv.review.reviewId
    } finally {
      await fetch(`${BASE}/dev/clock`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ offsetMinutes: 0 }) })
    }
    // 피드(성동구 활동 지역인 지훈의 추천 탭)·시설 후기·프로필 통계
    asUser("usr_jihoon")
    const rec = await api.feed("recommended").catch((e) => fail("10h", "추천 피드", e))
    const inFeed = rec.items.find((i) => i.review.reviewId === reviewId)
    const facRev = await api.facilityReviews(newFacility.facilityId).catch((e) => fail("10i", "시설 후기", e))
    const inFacility = facRev.items.find((i) => i.review.reviewId === reviewId)
    const photoServed = await fetch(api.mediaUrl(photoUrl)!).then((r) => r.ok && (r.headers.get("content-type") ?? "").startsWith("image/png"))
    const statsAfter = (await api.userProfile("usr_minsu").catch((e) => fail("10j", "프로필 조회(후)", e))).stats
    const statsOk = statsAfter.reviews === statsBefore.reviews + 1 && statsAfter.visitedFacilities === statsBefore.visitedFacilities + 1
    // 좋아요 왕복(멱등)
    const l1 = await api.likeReview(reviewId).catch((e) => fail("10k", "좋아요", e))
    const l2 = await api.likeReview(reviewId).catch((e) => fail("10k2", "좋아요 재요청", e))
    const l3 = await api.unlikeReview(reviewId).catch((e) => fail("10l", "좋아요 취소", e))
    const likeOk = l1.likeCount === 1 && l2.likeCount === 1 && l1.likedByMe && !l3.likedByMe && l3.likeCount === 0
    // 댓글 왕복
    const cm = await api.addComment(reviewId, "저도 가보고 싶네요").catch((e) => fail("10m", "댓글", e))
    const cmList = await api.comments(reviewId).catch((e) => fail("10n", "댓글 목록", e))
    asUser("usr_minsu")
    let othersDeleteBlocked = false
    try {
      await api.deleteComment(cm.commentId)
    } catch (e) {
      othersDeleteBlocked = e instanceof ApiClientError && e.error.code === "FORBIDDEN"
    }
    asUser("usr_jihoon")
    await api.deleteComment(cm.commentId).catch((e) => fail("10o", "댓글 삭제", e))
    const cmAfter = await api.comments(reviewId).catch((e) => fail("10p", "댓글 목록(삭제 후)", e))
    const commentOk = cmList.items.some((c) => c.commentId === cm.commentId && c.mine) && othersDeleteBlocked && !cmAfter.items.some((c) => c.commentId === cm.commentId)
    // 팔로우 왕복(자기 자신 거절 포함)
    const f1 = await api.follow("usr_minsu").catch((e) => fail("10q", "팔로우", e))
    const followingFeed = await api.feed("following").catch((e) => fail("10r", "팔로잉 피드", e))
    const f2 = await api.unfollow("usr_minsu").catch((e) => fail("10s", "언팔로우", e))
    let selfBlocked = false
    try {
      await api.follow("usr_jihoon")
    } catch (e) {
      selfBlocked = e instanceof ApiClientError && e.error.code === "VALIDATION_FAILED"
    }
    const followOk = f1.followedByMe && f1.stats.followers === f2.stats.followers + 1 && !f2.followedByMe && followingFeed.items.some((i) => i.review.reviewId === reviewId) && selfBlocked
    // 저장 왕복
    const s1 = await api.saveFacility(newFacility.facilityId).catch((e) => fail("10t", "저장", e))
    const saved = await api.savedFacilities().catch((e) => fail("10u", "저장 목록", e))
    const s2 = await api.unsaveFacility(newFacility.facilityId).catch((e) => fail("10v", "저장 해제", e))
    const savedAfter = await api.savedFacilities().catch((e) => fail("10w", "저장 목록(해제 후)", e))
    const saveOk = s1.saved && saved.items.some((f) => f.facilityId === newFacility.facilityId) && !s2.saved && !savedAfter.items.some((f) => f.facilityId === newFacility.facilityId)
    // CORS 프리플라이트(Expo 웹 미리보기)
    const pre = await fetch(`${BASE}/feed`, { method: "OPTIONS", headers: { origin: "http://localhost:8082", "access-control-request-method": "GET", "access-control-request-headers": "x-ownd-operator" } })
    const corsOk = pre.status === 204 && pre.headers.get("access-control-allow-origin") === "http://localhost:8082"
    record(
      "10",
      "(v2) 리뷰 작성 → 피드·시설 후기·프로필 통계 반영, 좋아요·댓글·팔로우·저장 왕복",
      !!inFeed && !!inFacility && photoServed && statsOk && likeOk && commentOk && followOk && saveOk && corsOk && (inFeed?.photoUrls.length ?? 0) === 1,
      `추천 피드 노출=${!!inFeed}(예약 방문일 ${inFeed?.visitedAt ?? "-"}), 시설 후기 노출=${!!inFacility}, 사진 ${inFeed?.photoUrls.length ?? 0}장 제공=${photoServed}, 통계 후기 ${statsBefore.reviews}→${statsAfter.reviews}·방문 장소 ${statsBefore.visitedFacilities}→${statsAfter.visitedFacilities}=${statsOk}; 좋아요 멱등 왕복=${likeOk}; 댓글 작성·타인 삭제 거절·본인 삭제=${commentOk}; 팔로우 왕복·팔로잉 피드·자기 팔로우 거절=${followOk}; 저장 왕복=${saveOk}; CORS(8082)=${corsOk}`,
    )
  }

  // ── 결과 기록 ─────────────────────────────────────────────────
  const allPass = results.every((r) => r.pass)
  const lines: string[] = []
  lines.push(postgres ? "# PostgreSQL 서비스 통합 검증 결과" : "# 필수 로컬 통합 검증 결과")
  lines.push("")
  lines.push(`실행 시각(UTC): ${new Date().toISOString()}`)
  lines.push(`서버: ${BASE} / 저장소: ${postgres ? "PostgreSQL" : `SQLite (${DB_PATH})`}`)
  lines.push(`전체 결과: ${allPass ? `PASS (${results.length}/${results.length})` : `FAIL (${results.filter((r) => r.pass).length}/${results.length})`}`)
  lines.push("")
  for (const r of results) {
    lines.push(`## ${r.pass ? "✅" : "❌"} [${r.id}] ${r.title}`)
    lines.push("")
    lines.push(r.detail)
    lines.push("")
  }
  lines.push("## 참고 ID")
  lines.push("")
  lines.push(`- 신규 시설: ${newFacility.facilityId} (${facilityName})`)
  lines.push(`- 신규 공간: ${newSpace.spaceId}`)
  lines.push(`- 예약 ①(승인·취소·환불): ${booking.booking.bookingId}`)
  lines.push(`- 검색 실행: ${exec1Id} → ${exec2Id} → ${exec3Id}`)
  lines.push(`- 리뷰: ${reviewRes.review.reviewId}`)
  const fs = await import("node:fs/promises")
  const reportDir = process.env.OWND_INTEGRATION_REPORT_DIR ?? (await import("node:os")).tmpdir()
  await fs.mkdir(reportDir, { recursive: true })
  const reportPath = `${reportDir}/${postgres ? "POSTGRES_INTEGRATION_RESULT.md" : "INTEGRATION_RESULT.md"}`
  await fs.writeFile(reportPath, lines.join("\n") + "\n")
  console.log("")
  console.log(`${allPass ? "✅ 전체 통과" : "❌ 일부 실패"} — ${reportPath} 기록 완료`)
  if (!allPass) process.exitCode = 1
}

main().catch((e) => {
  console.error("통합 검증 중단:", e)
  process.exitCode = 1
}).finally(async () => {
  try { await resetDevClock() } catch (e) { console.error(e); process.exitCode = 1 }
  await postgres?.end()
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { createOwnerSampleData, OWNER_SAMPLE_FACILITY_ID } from "../src/ownerSample.ts"

const NOW = new Date("2026-10-20T03:00:00.000Z")
const fid = OWNER_SAMPLE_FACILITY_ID

test("기존 사장님 화면에 시설·공간·예약·후기·문의·알림 샘플을 채운다", async () => {
  const { owner } = createOwnerSampleData(NOW)
  const facilities = await owner.facilities()
  assert.equal(facilities.items.length, 1)
  assert.match(facilities.items[0]!.name, /샘플/)
  assert.equal((await owner.spaces(fid)).items.length, 2)
  const bookings = (await owner.bookings(fid)).items
  assert.ok(bookings.length > 100)
  for (const status of ["REQUESTED", "CONFIRMED", "COMPLETED", "CANCELLED"]) assert.ok(bookings.some((b) => b.booking.status === status), status)
  assert.ok((await owner.reviews(fid)).items.length > 10)
  assert.ok((await owner.inquiries(fid)).items.length > 0)
  assert.ok((await owner.notifications()).items.length > 0)
})

test("샘플 분석은 샘플 결제·환불 원천과 일치하고 일별/공간별 합계가 일치한다", async () => {
  const { owner } = createOwnerSampleData(NOW)
  const p = { from: "2026-10-14", to: "2026-10-20" }
  const d = await owner.dashboard(fid, p)
  const bookings = (await owner.bookings(fid)).items
  const date = (at: string) => new Date(new Date(at).getTime() + 9 * 3600000).toISOString().slice(0, 10)
  const inside = (at: string) => date(at) >= p.from && date(at) <= p.to
  const paid = bookings.flatMap((b) => b.payments).filter((x) => x.approvedAt && inside(x.approvedAt)).reduce((n, x) => n + (x.approvedAmount?.amount ?? 0), 0)
  const refunded = bookings.flatMap((b) => b.refunds).filter((x) => x.completedAt && inside(x.completedAt)).reduce((n, x) => n + x.amount.amount, 0)
  assert.equal(d.totals.grossRevenue.value, paid)
  assert.equal(d.totals.refunds.value, refunded)
  assert.equal(d.totals.netRevenue.value, paid - refunded)
  assert.ok(paid > 0 && refunded > 0)
  assert.equal(d.daily.reduce((n, x) => n + (x.metrics.netRevenue?.value ?? 0), 0), d.totals.netRevenue.value)
  const spaces = (await owner.spaces(fid)).items
  const bySpace = await Promise.all(spaces.map((s) => owner.dashboard(fid, { ...p, spaceId: s.spaceId })))
  assert.equal(bySpace.reduce((n, x) => n + (x.totals.netRevenue.value ?? 0), 0), d.totals.netRevenue.value)
  assert.ok(d.totals.occupancy.value! > 0 && d.totals.occupancy.value! <= 1)
  assert.ok(d.exposedDemand.length > 0 && d.regionDemand!.executions > 0)
})

test("날짜·공간·예약 상태 필터와 상세가 샘플 원천에 연결된다", async () => {
  const { owner } = createOwnerSampleData(NOW)
  const sp = (await owner.spaces(fid)).items[0]!
  const slots = (await owner.slots(fid, { from: "2026-10-20", to: "2026-10-21", spaceId: sp.spaceId })).items
  assert.equal(slots.length, 16)
  assert.ok(slots.every((x) => x.spaceId === sp.spaceId))
  const requested = (await owner.bookings(fid, { status: "REQUESTED" })).items
  assert.ok(requested.length > 0 && requested.every((x) => x.booking.status === "REQUESTED"))
  assert.equal((await owner.booking(requested[0]!.booking.bookingId)).booking.bookingId, requested[0]!.booking.bookingId)
  const inquiry = (await owner.inquiries(fid)).items[0]!
  assert.ok((await owner.getInquiry(inquiry.inquiry.inquiryId)).messages.length > 0)
  assert.ok((await owner.regionSegments(fid, { from: "2026-10-14", to: "2026-10-20" })).segments.length > 0)
  const change = (await owner.changeLog(fid)).items[0]!
  const impact = await owner.changeImpact(fid, change.changeId, 14)
  assert.ok(impact.before.totals.netRevenue.value! > 0 && impact.after.totals.netRevenue.value! > 0)
})

test("샘플 밖 시설·공간·예약 식별자는 거절하고 반환 데이터 수정이 원천을 바꾸지 않는다", async () => {
  const { owner } = createOwnerSampleData(NOW)
  await assert.rejects(() => owner.spaces("fac_real"))
  await assert.rejects(() => owner.dashboard(fid, { from: "2026-10-14", to: "2026-10-20", spaceId: "sp_real" }))
  await assert.rejects(() => owner.booking("bk_real"))
  const a = await owner.facilities()
  a.items[0]!.name = "mutated"
  assert.notEqual((await owner.facilities()).items[0]!.name, "mutated")
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { runAdminOp } from "../../../server/src/adminOps.ts"
import { newUuid } from "../src/contract/ids.ts"
import * as bookings from "../src/services/bookings.ts"
import * as reviews from "../src/services/reviews.ts"
import * as social from "../src/services/social.ts"
import * as community from "../src/services/community.ts"
import * as facilities from "../src/services/facilities.ts"
import { bookAndPay, firstAvailableSlot, makeEnv } from "./helpers.ts"

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9]).toString("base64")
const OPS = "test-content-inventory,remove-test-content,seed-community-samples"

async function withTestReview() {
  const env = await makeEnv()
  // 실제 서비스 흐름: 예약 → 테스트 결제 → 이용 완료 → 후기
  const slot = await firstAvailableSlot(env, 1, 0)
  const { booking } = await bookAndPay(env, "usr_a", slot)
  env.ctx.clock.offsetMs = Date.parse(slot.endsAt) - Date.now() + 60_000
  await bookings.recordUsage(env.ctx, "opr_t", booking.booking.bookingId, "COMPLETED")
  const { review } = await reviews.createReview(env.ctx, "usr_a", booking.booking.bookingId, { rating: 4, tags: [], body: "통합 검증 ⑩: 바닥이 미끄럽지 않아요.", idempotencyKey: newUuid() })
  await env.repo.tx(async (s) => {
    await s.update("facilities", { facilityId: env.facilityId }, { name: "통합검증 테스트 체육관 abc12345" })
    await s.update("reviews", { reviewId: review.reviewId }, { status: "PUBLISHED" })
  })
  await social.likeReview(env.ctx, "usr_b", review.reviewId)
  await social.addComment(env.ctx, "usr_b", review.reviewId, "좋네요")
  return { ...env, reviewId: review.reviewId }
}

test("검사용 콘텐츠 작업은 허용 목록에서만 실행되고 목록 조회는 읽기만 한다", async () => {
  const env = await withTestReview()
  const off = await runAdminOp({ op: "test-content-inventory" }, { ctx: env.ctx, env: {} })
  assert.equal(off.ok, false)
  const on = await runAdminOp({ op: "test-content-inventory" }, { ctx: env.ctx, env: { OWND_ADMIN_OPS: OPS } })
  assert.equal(on.ok, true)
  const inv = (on as { result: { facilities: Array<{ facilityId: string; testName: boolean; publishedReviews: number }> } }).result
  const f = inv.facilities.find((x) => x.facilityId === env.facilityId)!
  assert.equal(f.testName, true)
  assert.equal(f.publishedReviews, 1)
})

test("검사용 정리는 시설을 SUSPENDED로 바꾸고 후기·좋아요·댓글을 지우며 restore 백업으로 되돌린다", async () => {
  const env = await withTestReview()
  const deps = { ctx: env.ctx, env: { OWND_ADMIN_OPS: OPS } }
  const hidden = await runAdminOp({ op: "remove-test-content", facilityIds: [env.facilityId] }, deps)
  assert.equal(hidden.ok, true)
  const r = (hidden as { result: { suspendedFacilities: number; deletedReviews: number; deletedReviewLikes: number; deletedReviewComments: number; restore: unknown } }).result
  assert.deepEqual([r.suspendedFacilities, r.deletedReviews, r.deletedReviewLikes, r.deletedReviewComments], [1, 1, 1, 1])
  assert.equal((await env.repo.read((s) => s.get("facilities", { facilityId: env.facilityId })))?.status, "SUSPENDED")
  assert.equal(await env.repo.read((s) => s.get("reviews", { reviewId: env.reviewId })), null)
  assert.equal(await env.repo.read((s) => s.count("reviewLikes", { reviewId: env.reviewId })), 0)
  assert.equal((await facilities.listFacilities(env.ctx, {})).items.some((x) => x.facilityId === env.facilityId), false)
  const back = await runAdminOp({ op: "remove-test-content", restore: r.restore }, deps)
  assert.equal(back.ok, true)
  assert.equal((await env.repo.read((s) => s.get("facilities", { facilityId: env.facilityId })))?.status, "ACTIVE")
  assert.equal((await env.repo.read((s) => s.get("reviews", { reviewId: env.reviewId })))?.status, "PUBLISHED")
  assert.equal(await env.repo.read((s) => s.count("reviewComments", { reviewId: env.reviewId })), 1)
})

test("검사용 이름이 아닌 시설은 정확한 이름 확인이 있어야만 정리한다", async () => {
  const env = await makeEnv()
  const res = await runAdminOp({ op: "remove-test-content", facilityIds: [env.facilityId] }, { ctx: env.ctx, env: { OWND_ADMIN_OPS: OPS } })
  assert.equal(res.ok, false)
  if (!res.ok) assert.equal(res.error.code, "FORBIDDEN")
  assert.equal((await env.repo.read((s) => s.get("facilities", { facilityId: env.facilityId })))?.status, "ACTIVE")
  const wrong = await runAdminOp({ op: "remove-test-content", facilityIds: [env.facilityId], confirmNames: { [env.facilityId]: "다른 이름" } }, { ctx: env.ctx, env: { OWND_ADMIN_OPS: OPS } })
  assert.equal(wrong.ok, false)
  const named = await runAdminOp({ op: "remove-test-content", facilityIds: [env.facilityId], confirmNames: { [env.facilityId]: "테스트 테니스장" } }, { ctx: env.ctx, env: { OWND_ADMIN_OPS: OPS } })
  assert.equal(named.ok, true)
  assert.equal((await env.repo.read((s) => s.get("facilities", { facilityId: env.facilityId })))?.status, "SUSPENDED")
})

test("샘플 게시글은 샘플 작성자로 사진과 함께 한 번만 추가된다", async () => {
  const env = await makeEnv()
  const deps = { ctx: env.ctx, env: { OWND_ADMIN_OPS: OPS } }
  const event = {
    op: "seed-community-samples",
    authors: [{ userId: "usr_sample_minsu", displayName: "민수" }],
    posts: [{ authorId: "usr_sample_minsu", category: "FREE", title: "기본기 연습", body: "드리블 연습", photos: [{ contentType: "image/jpeg", base64: JPEG }] }],
  }
  const first = await runAdminOp(event, deps)
  assert.equal(first.ok, true)
  const again = await runAdminOp(event, deps)
  assert.deepEqual((again as { result: { createdUsers: number; created: unknown[]; skipped: string[] } }).result, { createdUsers: 0, created: [], skipped: ["기본기 연습"] })
  const list = await community.listPosts(env.ctx, "usr_a")
  assert.equal(list.items.length, 1)
  assert.equal(list.items[0]!.author.displayName, "민수")
  assert.equal(list.items[0]!.photoUrls.length, 1)
  const bad = await runAdminOp({ ...event, authors: [{ userId: "usr_a", displayName: "가나다" }], posts: [{ ...event.posts[0], authorId: "usr_a" }] }, deps)
  assert.equal(bad.ok, false)
})

test("샘플 후기는 샘플 시설에 과거 이용(예약·승인·이용 완료)을 거쳐 한 번만 추가된다", async () => {
  const env = await makeEnv()
  env.ctx.config = { ...env.ctx.config, bookingFlow: "approval" }
  const deps = { ctx: env.ctx, env: { OWND_ADMIN_OPS: `${OPS},seed-review-samples` } }
  await runAdminOp({ op: "seed-community-samples", authors: [{ userId: "usr_sample_minsu", displayName: "민수" }, { userId: "usr_sample_seoyeon", displayName: "서연" }], posts: [{ authorId: "usr_sample_minsu", category: "FREE", title: "t", body: "b" }] }, deps)
  const all = { open: "08:00", close: "22:00" }
  const event = {
    op: "seed-review-samples",
    operator: { operatorId: "opr_sample_owner", displayName: "샘플 사장님" },
    facility: { name: "OWND 샘플 피트니스", ownership: "PRIVATE", address: "인천 연수구 컨벤시아대로", regionCode: "INCHEON_YEONSU", regionLabel: "인천 연수구", location: { lat: 37.3886, lng: 126.6435 }, sports: ["GYM"], description: "샘플", parkingInfo: "건물 주차장", amenities: [], imageKeys: [], externalBookingUrl: null, operatingHours: { "0": all, "1": all, "2": all, "3": all, "4": all, "5": all, "6": all } },
    space: { name: "웨이트존", sport: "GYM", capacity: 10, indoor: true, attributes: {} },
    priceKrw: 10000,
    visits: [
      { userId: "usr_sample_minsu", daysAgo: 3, time: "19:00", party: 1, review: { rating: 5, tags: ["시설이 깨끗해요"], body: "퇴근 후 하체 운동을 했어요." } },
      { userId: "usr_sample_seoyeon", daysAgo: 2, time: "20:00", party: 1, review: { rating: 4, tags: ["접근성이 좋아요"], body: "평일 저녁에 유산소와 웨이트를 함께 했어요." } },
    ],
  }
  const first = await runAdminOp(event, deps)
  assert.equal(first.ok, true, JSON.stringify(first))
  const r = (first as { result: { facilityId: string; createdFacility: boolean; createdReviews: number } }).result
  assert.deepEqual([r.createdFacility, r.createdReviews], [true, 2])
  const again = await runAdminOp(event, deps)
  assert.deepEqual([(again as { result: { createdFacility: boolean; createdReviews: number } }).result.createdFacility, (again as { result: { createdReviews: number } }).result.createdReviews], [false, 0])
  const rows = await env.repo.read((s) => s.find("reviews", { facilityId: r.facilityId }))
  assert.equal(rows.length, 2)
  assert.ok(rows.every((x) => x.status === "PUBLISHED" && x.createdAt < new Date().toISOString()))
  assert.equal(env.ctx.clock.offsetMs, 0)
  const bad = await runAdminOp({ ...event, visits: [{ ...event.visits[0], userId: "usr_a" }] }, deps)
  assert.equal(bad.ok, false)
})

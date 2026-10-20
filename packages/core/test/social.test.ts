// v2 소셜: 멱등 토글·자기 팔로우 거절·피드는 PUBLISHED만·사진 키 소유 검증·댓글 규칙·동기화 버전
import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import { newUuid } from "../src/contract/ids.ts"
import * as bookings from "../src/services/bookings.ts"
import * as reviews from "../src/services/reviews.ts"
import * as social from "../src/services/social.ts"
import { bookAndPay, firstAvailableSlot, makeEnv, type TestEnv } from "./helpers.ts"

const PNG_1x1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code

/** 예약 → 테스트 결제 → (시계 이동) 이용 완료 → 리뷰. 실제 서비스 흐름 그대로 */
async function completedVisit(env: TestEnv, userId: string, index: number) {
  const slot = await firstAvailableSlot(env, 1, index)
  const { booking } = await bookAndPay(env, userId, slot)
  env.ctx.clock.offsetMs = Date.parse(slot.endsAt) - Date.now() + 60_000
  await bookings.recordUsage(env.ctx, "opr_t", booking.booking.bookingId, "COMPLETED")
  return booking.booking.bookingId
}
async function reviewed(env: TestEnv, userId: string, index: number, body = "코트가 깨끗하고 좋았어요", photoRefs?: string[]) {
  const bookingId = await completedVisit(env, userId, index)
  const r = await reviews.createReview(env.ctx, userId, bookingId, { rating: 5, tags: ["시설이 깨끗해요"], body, photoRefs, idempotencyKey: newUuid() })
  env.ctx.clock.offsetMs = 0
  return r.review
}

test("팔로우: 멱등(재요청 에러 없음)·자기 자신 거절·해제 멱등·통계 반영", async () => {
  const env = await makeEnv()
  await assert.rejects(social.follow(env.ctx, "usr_a", "usr_a"), isCode("VALIDATION_FAILED"))
  const p1 = await social.follow(env.ctx, "usr_a", "usr_b")
  const p2 = await social.follow(env.ctx, "usr_a", "usr_b")
  assert.equal(p1.followedByMe, true)
  assert.equal(p2.followedByMe, true)
  assert.equal(p2.stats.followers, 1)
  const u1 = await social.unfollow(env.ctx, "usr_a", "usr_b")
  const u2 = await social.unfollow(env.ctx, "usr_a", "usr_b")
  assert.equal(u1.followedByMe, false)
  assert.equal(u2.stats.followers, 0)
  await assert.rejects(social.follow(env.ctx, "usr_a", "usr_nobody"), isCode("NOT_FOUND"))
})

test("쓰기는 동기화 버전을 올린다(팔로우·좋아요·저장)", async () => {
  const env = await makeEnv()
  const v0 = await env.repo.syncVersion()
  await social.follow(env.ctx, "usr_a", "usr_b")
  await social.saveFacility(env.ctx, "usr_a", env.facilityId)
  assert.ok((await env.repo.syncVersion()) >= v0 + 2)
})

test("피드는 PUBLISHED 리뷰만: 검토 대기(IN_REVIEW) 리뷰는 피드·시설 후기·통계에서 제외", async () => {
  const env = await makeEnv()
  const ok = await reviewed(env, "usr_b", 0)
  const held = await reviewed(env, "usr_b", 1, "씨발 별로") // 개발용 금칙어 → IN_REVIEW
  assert.equal(ok.status, "PUBLISHED")
  assert.equal(held.status, "IN_REVIEW")
  const rec = await social.feed(env.ctx, "usr_a", "recommended")
  assert.deepEqual(rec.items.map((i) => i.review.reviewId), [ok.reviewId])
  assert.equal(rec.items[0].author.displayName, "라마바")
  assert.ok(rec.items[0].visitedAt) // 이용한 슬롯 시작 시각(예약 방문 인증)
  const fac = await social.facilityReviews(env.ctx, "usr_a", env.facilityId)
  assert.deepEqual(fac.items.map((i) => i.review.reviewId), [ok.reviewId])
  // 팔로잉 탭: 팔로우 전 0건 → 팔로우 후 1건
  assert.equal((await social.feed(env.ctx, "usr_a", "following")).items.length, 0)
  await social.follow(env.ctx, "usr_a", "usr_b")
  const fol = await social.feed(env.ctx, "usr_a", "following")
  assert.equal(fol.items.length, 1)
  assert.equal(fol.items[0].authorFollowedByMe, true)
  // 내 리뷰는 추천 피드에서 제외
  assert.equal((await social.feed(env.ctx, "usr_b", "recommended")).items.length, 0)
  const prof = await social.userProfile(env.ctx, "usr_a", "usr_b")
  assert.equal(prof.stats.reviews, 1)
  assert.equal(prof.stats.visitedFacilities, 1)
  // 검토 대기 리뷰에는 반응할 수 없다
  await assert.rejects(social.likeReview(env.ctx, "usr_a", held.reviewId), isCode("NOT_FOUND"))
})

test("좋아요 멱등·댓글 1~300자·본인 댓글만 삭제(soft)", async () => {
  const env = await makeEnv()
  const r = await reviewed(env, "usr_b", 0)
  assert.deepEqual(await social.likeReview(env.ctx, "usr_a", r.reviewId), { likeCount: 1, likedByMe: true })
  assert.deepEqual(await social.likeReview(env.ctx, "usr_a", r.reviewId), { likeCount: 1, likedByMe: true })
  assert.deepEqual(await social.unlikeReview(env.ctx, "usr_a", r.reviewId), { likeCount: 0, likedByMe: false })
  assert.deepEqual(await social.unlikeReview(env.ctx, "usr_a", r.reviewId), { likeCount: 0, likedByMe: false })
  await assert.rejects(social.addComment(env.ctx, "usr_a", r.reviewId, "   "), isCode("VALIDATION_FAILED"))
  await assert.rejects(social.addComment(env.ctx, "usr_a", r.reviewId, "가".repeat(301)), isCode("VALIDATION_FAILED"))
  const c = await social.addComment(env.ctx, "usr_a", r.reviewId, "가".repeat(300))
  assert.equal(c.mine, true)
  await assert.rejects(social.deleteComment(env.ctx, "usr_b", c.commentId), isCode("FORBIDDEN"))
  await social.deleteComment(env.ctx, "usr_a", c.commentId)
  await social.deleteComment(env.ctx, "usr_a", c.commentId) // 멱등
  assert.equal((await social.listComments(env.ctx, "usr_a", r.reviewId)).items.length, 0)
  const row = await env.repo.read((s) => s.get("reviewComments", { commentId: c.commentId }))
  assert.ok(row?.deletedAt, "삭제는 soft delete")
})

test("저장한 장소: 멱등 저장·해제, 목록은 서버 요약", async () => {
  const env = await makeEnv()
  assert.deepEqual(await social.saveFacility(env.ctx, "usr_a", env.facilityId), { saved: true })
  assert.deepEqual(await social.saveFacility(env.ctx, "usr_a", env.facilityId), { saved: true })
  assert.equal((await social.savedFacilities(env.ctx, "usr_a")).items.length, 1)
  assert.deepEqual(await social.unsaveFacility(env.ctx, "usr_a", env.facilityId), { saved: false })
  assert.deepEqual(await social.unsaveFacility(env.ctx, "usr_a", env.facilityId), { saved: false })
  assert.equal((await social.savedFacilities(env.ctx, "usr_a")).items.length, 0)
})

test("리뷰 사진: 형식·내용 검사, 본인이 올린 키만 붙일 수 있음, 최대 4장", async () => {
  const env = await makeEnv()
  await assert.rejects(social.uploadReviewPhoto(env.ctx, "usr_a", { contentType: "image/gif" as "image/png", base64: PNG_1x1 }), isCode("VALIDATION_FAILED"))
  await assert.rejects(social.uploadReviewPhoto(env.ctx, "usr_a", { contentType: "image/jpeg", base64: PNG_1x1 }), isCode("VALIDATION_FAILED")) // 내용이 PNG
  const mine = await social.uploadReviewPhoto(env.ctx, "usr_a", { contentType: "image/png", base64: PNG_1x1 })
  const others = await social.uploadReviewPhoto(env.ctx, "usr_b", { contentType: "image/png", base64: PNG_1x1 })
  assert.ok(mine.photoRef.startsWith("uploads/review-photos/usr_a/"))
  assert.equal(mine.url, `/media/objects/${mine.photoRef}`)
  const bookingId = await completedVisit(env, "usr_a", 0)
  const base = { rating: 4, tags: [], body: "좋아요" }
  await assert.rejects(reviews.createReview(env.ctx, "usr_a", bookingId, { ...base, photoRefs: [others.photoRef], idempotencyKey: newUuid() }), isCode("FORBIDDEN"))
  await assert.rejects(
    reviews.createReview(env.ctx, "usr_a", bookingId, { ...base, photoRefs: ["uploads/review-photos/usr_a/없는사진.png"], idempotencyKey: newUuid() }),
    isCode("VALIDATION_FAILED"),
  )
  const five = await Promise.all([1, 2, 3, 4, 5].map(() => social.uploadReviewPhoto(env.ctx, "usr_a", { contentType: "image/png", base64: PNG_1x1 })))
  await assert.rejects(reviews.createReview(env.ctx, "usr_a", bookingId, { ...base, photoRefs: five.map((x) => x.photoRef), idempotencyKey: newUuid() }), isCode("VALIDATION_FAILED"))
  const ok = await reviews.createReview(env.ctx, "usr_a", bookingId, { ...base, photoRefs: [mine.photoRef], idempotencyKey: newUuid() })
  assert.deepEqual(ok.review.photoRefs, [mine.photoRef])
  env.ctx.clock.offsetMs = 0
  const feed = await social.facilityReviews(env.ctx, "usr_b", env.facilityId)
  assert.deepEqual(feed.items[0].photoUrls, [mine.url])
})

test("프로필 수정: 검증 + 닉네임은 users 원본에 반영", async () => {
  const env = await makeEnv()
  await assert.rejects(social.updateMyProfile(env.ctx, "usr_a", { bio: "가".repeat(81) }), isCode("VALIDATION_FAILED"))
  await assert.rejects(social.updateMyProfile(env.ctx, "usr_a", { regionCode: "MARS" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(social.updateMyProfile(env.ctx, "usr_a", { favoriteSports: ["CHESS"] }), isCode("VALIDATION_FAILED"))
  const r = await social.updateMyProfile(env.ctx, "usr_a", { displayName: "새이름", bio: "안녕하세요", regionCode: "SEOUL_SEONGDONG", favoriteSports: ["TENNIS"] })
  assert.equal(r.user.displayName, "새이름")
  assert.equal(r.user.bio, "안녕하세요")
  const me = await social.myProfile(env.ctx, "usr_a")
  assert.equal(me.profile.regionCode, "SEOUL_SEONGDONG")
  assert.deepEqual(me.profile.favoriteSports, ["TENNIS"])
})

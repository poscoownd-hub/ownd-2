// 운영 콘텐츠 정리 관리 작업(관리 함수 전용, OWND_ADMIN_OPS 허용 목록에 있어야 실행).
// - test-content-inventory: 읽기만. 검사 스크립트(tools/local/integration.ts 등)가 운영에 남긴 시설·후기·사용자·게시글 목록.
// - remove-test-content: 지정한 검사용 시설의 후기(판단·좋아요·댓글 포함)를 삭제하고 시설은 SUSPENDED(예약·결제 기록 보존).
//   결과의 restore 백업을 다시 주면 되돌린다. 이름이 검사용 패턴과 맞지 않는 시설은 confirmNames(id → 정확한 이름)가 있어야 한다.
// - seed-review-samples: 샘플 사업자(opr_sample_*)의 샘플 시설 1개와 샘플 작성자(usr_sample_*)의 과거 이용 후기를 시드와 같은 서비스 흐름
//   (지난 날짜 슬롯 → 예약 → 사장님 승인 → 이용 완료 → 후기)으로 만든다. 시계는 이 작업 전용 복제본만 옮긴다. 같은 이름 시설·같은 후기는 재사용/건너뜀.
// - seed-community-samples: 샘플 작성자(usr_sample_*)와 게시글·사진을 일반 글쓰기 서비스 경로로 추가한다. 같은 작성자·제목이 있으면 건너뛴다.
import { OwndError } from "../../packages/core/src/contract/errors.ts"
import { SCHEMA_VERSION, type FacilityStatus } from "../../packages/core/src/contract/enums.ts"
import type { Review, ReviewDecision } from "../../packages/core/src/contract/entities.ts"
import type { ReviewComment, ReviewLike } from "../../packages/core/src/contract/social.ts"
import { AppClock, logChange, type Ctx } from "../../packages/core/src/services/context.ts"
import * as community from "../../packages/core/src/services/community.ts"
import * as facilitiesSvc from "../../packages/core/src/services/facilities.ts"
import * as bookingsSvc from "../../packages/core/src/services/bookings.ts"
import * as reviewsSvc from "../../packages/core/src/services/reviews.ts"
import { newUuid } from "../../packages/core/src/contract/ids.ts"
import { addDays, localToUtc, toLocalDate } from "../../packages/core/src/domain/time.ts"
import type { FacilityInput, SpaceInput } from "../../packages/core/src/contract/api.ts"

/** 검사 스크립트가 만든 이름(통합검증 시설, 클라우드 검증 시설, QA 시설) */
export const TEST_FACILITY_NAME = /통합\s?검증|검증장|화면 검증|\bQA\b/
const TEST_TEXT = /통합\s?검증|\bQA\b|테스트/
const SAMPLE_USER = /^usr_sample_[a-z0-9_]{2,30}$/
const ACTOR = "admin:remove-test-content"

const strList = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === "string" && x)) throw new OwndError("VALIDATION_FAILED", `${name} 목록이 필요해요.`)
  return [...new Set(v as string[])]
}

export async function testContentInventory(ctx: Ctx) {
  return ctx.repo.read(async (s) => {
    const facilities = await s.find("facilities", {}, { orderBy: [["createdAt", "asc"]] })
    const reviews = await s.find("reviews", {})
    const bookings = await s.find("bookings", {})
    const users = await s.find("users", {}, { orderBy: [["createdAt", "asc"]] })
    const posts = await s.find("communityPosts", { deletedAt: null }, { orderBy: [["createdAt", "asc"]] })
    const testIds = new Set(facilities.filter((f) => TEST_FACILITY_NAME.test(f.name)).map((f) => f.facilityId))
    return {
      facilities: facilities.map((f) => ({
        facilityId: f.facilityId, name: f.name, status: f.status, createdAt: f.createdAt, createdBy: f.createdBy, testName: testIds.has(f.facilityId),
        reviews: reviews.filter((r) => r.facilityId === f.facilityId).length,
        publishedReviews: reviews.filter((r) => r.facilityId === f.facilityId && r.status === "PUBLISHED").length,
        bookings: bookings.filter((b) => b.facilityId === f.facilityId).length,
      })),
      // 검사용 시설이 아닌 곳의 검사 문구 후기(따로 확인 대상)
      otherTestTextReviews: reviews.filter((r) => !testIds.has(r.facilityId) && TEST_TEXT.test(r.body ?? "")).map((r) => ({ reviewId: r.reviewId, facilityId: r.facilityId, status: r.status, body: (r.body ?? "").slice(0, 60), photos: r.photoRefs?.length ?? 0 })),
      users: users.map((u) => ({ userId: u.userId, displayName: u.displayName, status: u.status, createdBy: u.createdBy, createdAt: u.createdAt, reviews: reviews.filter((r) => r.userId === u.userId).length })),
      communityPosts: posts.map((p) => ({ postId: p.postId, authorId: p.authorId, category: p.category, title: p.title, createdAt: p.createdAt })),
    }
  })
}

type Backup = { facilities: Array<{ facilityId: string; status: FacilityStatus }>; reviews: Review[]; reviewDecisions: ReviewDecision[]; reviewLikes: ReviewLike[]; reviewComments: ReviewComment[] }

export async function removeTestContent(ctx: Ctx, e: { facilityIds?: unknown; confirmNames?: unknown; restore?: unknown; [key: string]: unknown }) {
  const at = ctx.clock.now().toISOString()
  if (e.restore !== undefined) {
    const r = e.restore as Backup
    if (!r || typeof r !== "object" || ![r.facilities, r.reviews, r.reviewDecisions, r.reviewLikes, r.reviewComments].every(Array.isArray)) throw new OwndError("VALIDATION_FAILED", "restore 백업 형식이 올바르지 않아요.")
    return ctx.repo.tx(async (s) => {
      for (const row of r.reviews) await s.insertIgnore("reviews", row)
      for (const row of r.reviewDecisions) await s.insertIgnore("reviewDecisions", row)
      for (const row of r.reviewLikes) await s.insertIgnore("reviewLikes", row)
      for (const row of r.reviewComments) await s.insertIgnore("reviewComments", row)
      for (const x of r.facilities) {
        const before = await s.get("facilities", { facilityId: x.facilityId })
        if (!before) throw new OwndError("NOT_FOUND", "시설을 찾을 수 없어요.", { facilityId: x.facilityId })
        await s.update("facilities", { facilityId: x.facilityId }, { status: x.status, updatedAt: at })
        await logChange(s, { facilityId: x.facilityId, targetType: "FACILITY", targetId: x.facilityId, changeType: "STATUS_CHANGE", before: { status: before.status }, after: { status: x.status }, reason: "검사용 데이터 정리 되돌리기", actorType: "SYSTEM", actorId: ACTOR, at })
      }
      return { restoredFacilities: r.facilities.length, restoredReviews: r.reviews.length }
    })
  }
  const ids = strList(e.facilityIds, "facilityIds")
  return ctx.repo.tx(async (s) => {
    const facilities = await s.find("facilities", { facilityId: { in: ids } })
    if (facilities.length !== ids.length) throw new OwndError("NOT_FOUND", "없는 시설이 있어요.", { missing: ids.filter((id) => !facilities.some((f) => f.facilityId === id)) })
    // 검사용 이름이 아닌 시설(예전 시드 등)은 이벤트에 정확한 이름을 함께 적어 확인한 경우에만 정리한다
    const confirmed = e.confirmNames === undefined ? {} : (e.confirmNames as Record<string, unknown>)
    const notTest = facilities.filter((f) => !TEST_FACILITY_NAME.test(f.name) && confirmed[f.facilityId] !== f.name)
    if (notTest.length) throw new OwndError("FORBIDDEN", "검사용 이름이 아닌 시설은 confirmNames로 이름을 확인해야 정리할 수 있어요.", { facilityIds: notTest.map((f) => f.facilityId) })
    const reviews = await s.find("reviews", { facilityId: { in: ids } })
    const reviewIds = reviews.map((r) => r.reviewId)
    const backup: Backup = { facilities: [], reviews, reviewDecisions: [], reviewLikes: [], reviewComments: [] }
    if (reviewIds.length) {
      backup.reviewDecisions = await s.find("reviewDecisions", { reviewId: { in: reviewIds } })
      backup.reviewLikes = await s.find("reviewLikes", { reviewId: { in: reviewIds } })
      backup.reviewComments = await s.find("reviewComments", { reviewId: { in: reviewIds } })
      await s.remove("reviewDecisions", { reviewId: { in: reviewIds } })
      await s.remove("reviewLikes", { reviewId: { in: reviewIds } })
      await s.remove("reviewComments", { reviewId: { in: reviewIds } })
      await s.remove("reviews", { reviewId: { in: reviewIds } })
    }
    for (const f of facilities) {
      if (f.status === "SUSPENDED") continue
      backup.facilities.push({ facilityId: f.facilityId, status: f.status })
      await s.update("facilities", { facilityId: f.facilityId }, { status: "SUSPENDED", updatedAt: at })
      await logChange(s, { facilityId: f.facilityId, targetType: "FACILITY", targetId: f.facilityId, changeType: "STATUS_CHANGE", before: { status: f.status }, after: { status: "SUSPENDED" }, reason: "검사용 데이터 정리(후기 삭제, 시설 비공개)", actorType: "SYSTEM", actorId: ACTOR, at })
    }
    return { suspendedFacilities: backup.facilities.length, deletedReviews: reviews.length, deletedReviewDecisions: backup.reviewDecisions.length, deletedReviewLikes: backup.reviewLikes.length, deletedReviewComments: backup.reviewComments.length, restore: backup }
  })
}

interface SamplePost { authorId: string; category: string; title: string; body: string; photos?: Array<{ contentType: string; base64: string }> }

export async function seedCommunitySamples(ctx: Ctx, e: { authors?: unknown; posts?: unknown; [key: string]: unknown }) {
  const authors = e.authors as Array<{ userId: string; displayName: string }>
  const posts = e.posts as SamplePost[]
  if (!Array.isArray(authors) || !authors.length || !authors.every((a) => a && SAMPLE_USER.test(a.userId) && typeof a.displayName === "string" && a.displayName.trim().length >= 2 && a.displayName.trim().length <= 20))
    throw new OwndError("VALIDATION_FAILED", "샘플 작성자는 usr_sample_* 아이디와 2~20자 이름이 필요해요.")
  if (!Array.isArray(posts) || !posts.length || posts.length > 20 || !posts.every((p) => p && authors.some((a) => a.userId === p.authorId)))
    throw new OwndError("VALIDATION_FAILED", "샘플 게시글(1~20개)은 샘플 작성자만 쓸 수 있어요.")
  const at = ctx.clock.now().toISOString()
  let createdUsers = 0
  await ctx.repo.tx(async (s) => {
    for (const a of authors) {
      if (await s.get("users", { userId: a.userId })) continue
      await s.insert("users", { userId: a.userId, displayName: a.displayName.trim(), status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "admin:sample", schemaVersion: SCHEMA_VERSION })
      createdUsers++
    }
  })
  const created: Array<{ postId: string; title: string; photos: number }> = []
  const skipped: string[] = []
  for (const p of posts) {
    const exists = await ctx.repo.read((s) => s.find("communityPosts", { authorId: p.authorId, title: p.title.trim(), deletedAt: null }))
    if (exists.length) {
      skipped.push(p.title)
      continue
    }
    const photoRefs: string[] = []
    for (const ph of p.photos ?? []) photoRefs.push((await community.uploadCommunityPhoto(ctx, p.authorId, ph as never)).photoRef)
    const post = await community.createPost(ctx, p.authorId, { category: p.category, title: p.title, body: p.body, photoRefs })
    created.push({ postId: post.postId, title: post.title, photos: post.photoUrls.length })
  }
  return { createdUsers, created, skipped }
}

const SAMPLE_OPERATOR = /^opr_sample_[a-z0-9_]{2,30}$/
interface SampleVisit { userId: string; daysAgo: number; time: string; party: number; review: { rating: number; tags: string[]; body: string } }

export async function seedReviewSamples(ctx: Ctx, e: { operator?: unknown; facility?: unknown; space?: unknown; priceKrw?: unknown; visits?: unknown; [key: string]: unknown }) {
  const op = e.operator as { operatorId: string; displayName: string }
  const facility = e.facility as FacilityInput
  const space = e.space as SpaceInput
  const visits = e.visits as SampleVisit[]
  const price = e.priceKrw
  if (!op || !SAMPLE_OPERATOR.test(op.operatorId) || typeof op.displayName !== "string" || !op.displayName.trim()) throw new OwndError("VALIDATION_FAILED", "샘플 사업자는 opr_sample_* 아이디와 이름이 필요해요.")
  if (!facility || typeof facility.name !== "string" || TEST_FACILITY_NAME.test(facility.name) || !space) throw new OwndError("VALIDATION_FAILED", "샘플 시설·공간 정보가 필요해요.")
  if (!Number.isInteger(price) || (price as number) < 0) throw new OwndError("VALIDATION_FAILED", "priceKrw는 0 이상의 정수예요.")
  if (!Array.isArray(visits) || !visits.length || visits.length > 10 || !visits.every((v) => v && SAMPLE_USER.test(v.userId) && Number.isInteger(v.daysAgo) && v.daysAgo >= 1 && v.daysAgo <= 30 && /^\d{2}:\d{2}$/.test(v.time) && v.review && typeof v.review.body === "string"))
    throw new OwndError("VALIDATION_FAILED", "샘플 방문(1~10개)은 샘플 작성자·1~30일 전·HH:MM 시간·후기가 필요해요.")
  if (bookingsSvc.bookingFlowOf(ctx) !== "approval") throw new OwndError("INVALID_STATE_TRANSITION", "샘플 후기는 승인제 예약 흐름에서만 만들어요.")
  // 작업 전용 시계(공유 컨테이너 시계는 건드리지 않는다)
  const clock = new AppClock()
  const c: Ctx = { ...ctx, clock }
  const setClock = (at: number) => { clock.offsetMs = at - Date.now() }
  const at = new Date().toISOString()
  const users = await ctx.repo.read((s) => s.find("users", { userId: { in: [...new Set(visits.map((v) => v.userId))] } }))
  if (users.length !== new Set(visits.map((v) => v.userId)).size) throw new OwndError("NOT_FOUND", "샘플 작성자를 먼저 만들어야 해요(seed-community-samples).")
  await ctx.repo.tx(async (s) => {
    if (!(await s.get("operators", { operatorId: op.operatorId }))) await s.insert("operators", { operatorId: op.operatorId, displayName: op.displayName.trim(), status: "ACTIVE", createdAt: at, updatedAt: at, createdBy: "admin:sample", schemaVersion: SCHEMA_VERSION })
  })
  let fac = (await ctx.repo.read((s) => s.find("facilities", { name: facility.name, createdBy: op.operatorId })))[0] ?? null
  const createdFacility = !fac
  if (!fac) {
    setClock(Date.now() - 31 * 86400000)
    fac = await facilitiesSvc.createFacility(c, op.operatorId, { ...facility, status: "ACTIVE" })
    await facilitiesSvc.createSpace(c, op.operatorId, fac.facilityId, space)
  }
  const spaceId = (await facilitiesSvc.ownerSpaces(c, op.operatorId, fac.facilityId))[0]!.spaceId
  const created: string[] = []
  const skipped: string[] = []
  const today = toLocalDate(new Date(), "Asia/Seoul")
  for (const v of [...visits].sort((a, b) => b.daysAgo - a.daysAgo)) {
    const dup = await ctx.repo.read((s) => s.find("reviews", { userId: v.userId, facilityId: fac!.facilityId }))
    if (dup.some((r) => r.body === v.review.body.trim())) { skipped.push(v.userId); continue }
    const date = addDays(today, -v.daysAgo)
    const startsAt = Date.parse(localToUtc(date, v.time, "Asia/Seoul"))
    setClock(startsAt - 2 * 86400000)
    const gen = await facilitiesSvc.generateSlots(c, op.operatorId, spaceId, { fromDate: date, toDate: date, startTimes: [v.time], durationMinutes: 60, price: { amount: price as number, currency: "KRW" } })
    const slot = gen.created[0]
    if (!slot) throw new OwndError("SLOT_UNAVAILABLE", `샘플 슬롯을 만들 수 없어요: ${date} ${v.time} (${gen.skipped.map((x) => x.reason).join(", ")})`)
    const b = await bookingsSvc.createBooking(c, v.userId, { slotId: slot.slotId, partySize: Math.min(v.party, slot.capacity), expectedPrice: slot.currentPrice!, sourceExecutionId: null, sourceCandidateId: null, channel: "DIRECT", idempotencyKey: newUuid() })
    await bookingsSvc.approveBooking(c, op.operatorId, b.booking.bookingId)
    setClock(Date.parse(slot.endsAt) + 30 * 60000)
    await bookingsSvc.recordUsage(c, op.operatorId, b.booking.bookingId, "COMPLETED")
    setClock(Date.parse(slot.endsAt) + 3 * 3600000)
    const r = await reviewsSvc.createReview(c, v.userId, b.booking.bookingId, { ...v.review, idempotencyKey: newUuid() })
    created.push(r.review.reviewId)
  }
  return { facilityId: fac.facilityId, createdFacility, createdReviews: created.length, reviewIds: created, skipped }
}

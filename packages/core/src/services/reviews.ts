// 리뷰: 이용 완료(usage COMPLETED) 예약만, 예약당 1건. 원문은 ObjectStorage + reviews(로컬 사본),
// 판단(review_decisions)은 별도 저장하고 원문을 덮어쓰지 않는다. 신뢰도 낮은 판단은 NEEDS_REVIEW.
import type { CreateReviewReq, CreateReviewRes, FacilityDetailRes } from "../contract/api.ts"
import type { Booking, Review, ReviewDecision } from "../contract/entities.ts"
import { REVIEW_ASPECT, SCHEMA_VERSION } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { REVIEW_TAGS } from "../contract/taxonomy.ts"
import { maskPii } from "../domain/parser.ts"
import { type Ctx, assertMembership, findIdempotent, isUniqueViolation, mustGet, nowIso, requestHash, requireString } from "./context.ts"
import { aspectSummary, ratingOf } from "./facilities.ts"
import { validatePhotoRefs } from "./social.ts"
import { JudgeMeter } from "./judgeMeter.ts"

/** 최소 콘텐츠 정책(개발용): 금칙어 포함 시 검토 대기 */
const BLOCKED_WORDS = /씨발|시발|병신|개새|좆/

export async function createReview(ctx: Ctx, userId: string, bookingId: string, req: CreateReviewReq): Promise<CreateReviewRes> {
  requireString(req.idempotencyKey, "idempotencyKey", { max: 100 })
  if (!Number.isInteger(req.rating) || req.rating < 1 || req.rating > 5) throw new OwndError("VALIDATION_FAILED", "평점은 1~5 사이 정수예요.")
  const tags = Array.isArray(req.tags) ? req.tags : []
  if (!tags.every((t) => (REVIEW_TAGS as readonly string[]).includes(t))) throw new OwndError("VALIDATION_FAILED", "선택할 수 없는 태그가 있어요.")
  const body = requireString(req.body ?? "", "후기 내용", { max: 2000, allowEmpty: true }).trim()
  // v2: 사진은 먼저 POST /api/uploads/review-photo 로 올리고 키만 받는다(최대 4장, 본인 업로드 키만)
  const photoRefs = await validatePhotoRefs(ctx, userId, req.photoRefs)
  const scope = `review:${bookingId}`
  // 사진이 없으면 v1과 같은 해시(기존 멱등 기록과 호환)
  const hash = requestHash(photoRefs.length ? { rating: req.rating, tags, body, photoRefs } : { rating: req.rating, tags, body })
  const at = nowIso(ctx)

  // 1) 자격 검사 + 멱등
  const pre = await ctx.repo.read(async (s) => {
    const prior = await findIdempotent(s, scope, req.idempotencyKey, hash)
    if (prior) {
      const review = (await s.get("reviews", { bookingId }))!
      return { done: { review, decisions: await s.find("reviewDecisions", { reviewId: review.reviewId }) } as CreateReviewRes }
    }
    const b = await mustGet(s.get("bookings", { bookingId }), "예약", { bookingId })
    if (b.userId !== userId) throw new OwndError("FORBIDDEN", "내 예약에만 후기를 남길 수 있어요.")
    const usage = await s.get("usages", { bookingId })
    if (b.status !== "COMPLETED" || usage?.status !== "COMPLETED") throw new OwndError("INVALID_STATE_TRANSITION", "이용 완료가 확인된 예약에만 후기를 남길 수 있어요.")
    if (await s.get("reviews", { bookingId })) throw new OwndError("INVALID_STATE_TRANSITION", "이 예약에는 이미 후기를 남겼어요.")
    return { booking: b, usageId: usage.usageId }
  })
  if ("done" in pre && pre.done) return pre.done
  const { booking, usageId } = pre as { booking: Booking; usageId: string }

  // 2) 원문 저장(ObjectStorage). 보존 기간은 별도 정책(null)
  const reviewId = newId("review")
  const stored = await ctx.storage.put({ key: `reviews/${booking.facilityId}/${reviewId}.txt`, body, contentType: "text/plain; charset=utf-8", retentionDays: null })
  const review: Review = {
    reviewId,
    bookingId,
    usageId,
    userId,
    facilityId: booking.facilityId,
    spaceId: booking.spaceId,
    rating: req.rating,
    tags,
    bodyRef: stored.key,
    body,
    photoRefs,
    status: BLOCKED_WORDS.test(body) ? "IN_REVIEW" : "PUBLISHED",
    reply: null,
    createdAt: at,
    updatedAt: at,
    createdBy: userId,
    schemaVersion: SCHEMA_VERSION,
  }
  try {
    await ctx.repo.tx(async (s) => {
      await s.insert("reviews", review)
      await s.insert("idempotency", { scope, key: req.idempotencyKey, requestHash: hash, response: { reviewId }, createdAt: at })
    })
  } catch (e) {
    if (isUniqueViolation(e, "booking_id")) throw new OwndError("INVALID_STATE_TRANSITION", "이 예약에는 이미 후기를 남겼어요.")
    throw e
  }

  // 3) 항목별 판단(개발용 판단기 또는 Jev) → review_decisions 별도 저장
  const decisions = await judge(ctx, review)
  return { review, decisions }
}

async function judge(ctx: Ctx, review: Review, opts: { isReprocess?: boolean } = {}): Promise<ReviewDecision[]> {
  const at = nowIso(ctx)
  const meter = new JudgeMeter("REVIEW_JUDGMENT", review.reviewId, opts)
  let rows: ReviewDecision[]
  try {
    const out = await meter.time(REVIEW_ASPECT.length, () => ctx.judge.judgeReview({ reviewId: review.reviewId, maskedBody: maskPii(review.body), tags: review.tags, aspects: [...REVIEW_ASPECT] }), (o) => o.decisions.filter((d) => d.stance === "UNDETERMINED").length)
    const allowed = new Set<string>(REVIEW_ASPECT)
    rows = out.decisions
      .filter((d) => allowed.has(d.aspect))
      .map((d) => ({
        reviewDecisionId: newId("reviewDecision"),
        reviewId: review.reviewId,
        facilityId: review.facilityId,
        aspect: d.aspect,
        stance: d.stance,
        intensity: d.intensity,
        confidence: d.confidence,
        judgeModel: out.meta.judgeVersion,
        questionSchemaVersion: out.meta.questionSchemaVersion,
        isDevelopmentJudge: out.meta.isDevelopment,
        decidedAt: at,
        reviewState: d.confidence < ctx.config.reviewConfidenceThreshold || d.stance === "UNDETERMINED" ? "NEEDS_REVIEW" : "ACCEPTED",
      }))
  } catch {
    // 판단기 실패 → 판단 보류(NEEDS_REVIEW). 판단을 만들어내지 않는다
    rows = REVIEW_ASPECT.map((aspect) => ({
      reviewDecisionId: newId("reviewDecision"),
      reviewId: review.reviewId,
      facilityId: review.facilityId,
      aspect,
      stance: "UNDETERMINED" as const,
      intensity: null,
      confidence: 0,
      judgeModel: "unavailable",
      questionSchemaVersion: "n/a",
      isDevelopmentJudge: true,
      decidedAt: at,
      reviewState: "NEEDS_REVIEW" as const,
    }))
  }
  await ctx.repo.tx(async (s) => {
    for (const r of rows) await s.insertIgnore("reviewDecisions", r)
    const log = meter.row(at)
    if (log) await s.insert("judgeCalls", log)
  })
  return rows
}

/**
 * 판단기 장애로 보류된 리뷰만 다시 판단한다(재처리 범위를 상한으로 제한하고 judge_calls에 재처리로 기록).
 * 이미 정상 판단이 있는 리뷰는 건드리지 않는다. 원문·게시 상태는 바꾸지 않는다.
 */
export async function rejudgeUnavailableReviews(ctx: Ctx, opts: { limit: number }): Promise<{ candidates: number; reprocessed: number; stillUnavailable: number }> {
  const limit = Math.min(200, Math.max(1, Math.floor(opts.limit)))
  const targets = await ctx.repo.read(async (s) => {
    const unavailable = await s.find("reviewDecisions", { judgeModel: "unavailable" })
    const ids = [...new Set(unavailable.map((d) => d.reviewId))].sort()
    const out: Review[] = []
    for (const reviewId of ids) {
      const judged = await s.count("reviewDecisions", { reviewId, judgeModel: { ne: "unavailable" } })
      if (judged) continue
      const r = await s.get("reviews", { reviewId })
      if (r) out.push(r)
      if (out.length >= limit) break
    }
    return out
  })
  let stillUnavailable = 0
  for (const r of targets) {
    const rows = await judge(ctx, r, { isReprocess: true })
    if (rows.every((d) => d.judgeModel === "unavailable")) stillUnavailable++
  }
  return { candidates: targets.length, reprocessed: targets.length - stillUnavailable, stillUnavailable }
}

export async function ownerReviews(
  ctx: Ctx,
  operatorId: string,
  facilityId: string,
): Promise<{
  items: Array<{ review: Review; decisions: ReviewDecision[]; booking: Booking; photoUrls: string[] }>
  aspectSummary: FacilityDetailRes["aspectSummary"]
  ratingAvg: number | null
  reviewCount: number
  minSample: number
}> {
  return ctx.repo.read(async (s) => {
    await assertMembership(s, operatorId, facilityId)
    const reviews = await s.find("reviews", { facilityId }, { orderBy: [["createdAt", "desc"]] })
    const decisions = await s.find("reviewDecisions", { reviewId: { in: reviews.map((r) => r.reviewId) } })
    const bookings = new Map((await s.find("bookings", { bookingId: { in: reviews.map((r) => r.bookingId) } })).map((b) => [b.bookingId, b]))
    const users = new Map((await s.find("users", { userId: { in: reviews.map((r) => r.userId) } })).map((u) => [u.userId, u]))
    return {
      items: reviews.map((r) => ({
        // 사장님 화면: 작성자 ID 대신 마스킹 이름만
        review: { ...r, userId: "", createdBy: maskedName(users.get(r.userId)?.displayName) },
        decisions: decisions.filter((d) => d.reviewId === r.reviewId),
        booking: { ...bookings.get(r.bookingId)!, userId: "", idempotencyKey: "" },
        // (v2 추가) 리뷰 사진 공개 경로("/media/objects/...")
        photoUrls: (r.photoRefs ?? []).map((k) => ctx.storage.publicUrl(k)),
      })),
      aspectSummary: await aspectSummary(s, facilityId, ctx.config.metricsMinSample),
      // (v2) 리뷰 탭 상단: 검증된(PUBLISHED) 리뷰 기준 평점·수(서버 계산), 표본 기준
      ...(await ratingOf(s, facilityId)),
      minSample: ctx.config.metricsMinSample,
    }
  })
}

function maskedName(n: string | undefined): string {
  if (!n) return "○○"
  return `${n[0]}○○`
}

export async function replyReview(ctx: Ctx, operatorId: string, reviewId: string, body: string): Promise<Review> {
  const text = requireString(body, "답변", { max: 1000 }).trim()
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const r = await mustGet(s.get("reviews", { reviewId }), "후기", { reviewId })
    await assertMembership(s, operatorId, r.facilityId)
    const reply = { body: text, operatorId, repliedAt: at }
    await s.update("reviews", { reviewId }, { reply, updatedAt: at })
    return { ...r, reply, updatedAt: at, userId: "" }
  })
}

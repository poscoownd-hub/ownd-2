import { MAX_REVIEW_PHOTO_BYTES } from "../contract/social.ts"
// v2 소셜 서비스: 프로필·팔로우·리뷰 피드·좋아요·댓글·저장한 장소·리뷰 사진 업로드 (contract/social.ts).
// 원칙
// - 피드의 글은 reviews(status=PUBLISHED)뿐이다. 새 "게시물" 테이블을 만들지 않는다 → 모든 피드 아이템은
//   booking → usage(COMPLETED)에 묶인 검증된 방문 후기다("예약 방문 인증"은 서버 사실).
// - 공개 정보: 닉네임·소개·활동 지역·관심 종목·공개 통계(D21). 연락처 등 PII 없음.
// - 토글형(팔로우·좋아요·저장)은 멱등: 이미 그 상태면 에러 없이 현재 상태를 돌려준다. 해제는 행 삭제(D20).
// - 댓글 삭제는 soft delete(deleted_at), 본인 댓글만.
// - 모든 쓰기는 repo.tx → 동기화 버전(sync version)이 오른다(상대 앱 폴링 반영).

import type { FacilitySummary } from "../contract/api.ts"
import type { Facility, Review, User } from "../contract/entities.ts"
import { OwndError } from "../contract/errors.ts"
import { newId, newUuid } from "../contract/ids.ts"
import type {
  CommentView,
  FeedItem,
  FeedRes,
  ProfileStats,
  PublicProfileRes,
  PublicUser,
  UpdateProfileReq,
  UploadPhotoReq,
  UserProfile,
} from "../contract/social.ts"
import { REGIONS, SPORTS } from "../contract/taxonomy.ts"
import type { Store, StoredUserProfile } from "../ports/repository.ts"
import { type Ctx, mustGet, nowIso } from "./context.ts"
import { facilitySummaries, imageUrls, ratingOf } from "./facilities.ts"

export const FEED_PAGE_SIZE = 20
export const MAX_REVIEW_PHOTOS = 4
export const MAX_PHOTO_BYTES = MAX_REVIEW_PHOTO_BYTES
export const BIO_MAX = 80
export const DISPLAY_NAME_MAX = 20
export const COMMENT_MAX = 300
/** 리뷰 사진 객체 키 접두사. 사용자 ID가 들어가므로 "본인이 올린 사진"을 키만으로 검증할 수 있다 */
export const REVIEW_PHOTO_PREFIX = "uploads/review-photos/"
export function reviewPhotoPrefixOf(userId: string): string {
  return `${REVIEW_PHOTO_PREFIX}${userId}/`
}

const PHOTO_TYPES: Record<UploadPhotoReq["contentType"], { ext: string; magic: (b: Uint8Array) => boolean }> = {
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "image/webp": {
    ext: "webp",
    magic: (b) => b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50,
  },
}

// ── 공통 조회 도우미 ─────────────────────────────────────
async function activeUser(s: Store, userId: string): Promise<User> {
  const u = await s.get("users", { userId })
  if (!u || u.status !== "ACTIVE") throw new OwndError("NOT_FOUND", "사용자를 찾을 수 없어요.", { userId })
  return u
}

function defaultProfile(u: User): StoredUserProfile {
  return { userId: u.userId, bio: "", regionCode: null, favoriteSports: [], avatarRef: null, updatedAt: u.updatedAt }
}

async function profilesOf(s: Store, users: User[]): Promise<Map<string, StoredUserProfile>> {
  const rows = await s.find("userProfiles", { userId: { in: users.map((u) => u.userId) } })
  const m = new Map(rows.map((p) => [p.userId, p]))
  for (const u of users) if (!m.has(u.userId)) m.set(u.userId, defaultProfile(u))
  return m
}

function publicUser(ctx: Ctx, u: User, p: StoredUserProfile | undefined): PublicUser {
  return { userId: u.userId, displayName: u.displayName, avatarUrl: p?.avatarRef ? ctx.storage.publicUrl(p.avatarRef) : null, bio: p?.bio ?? "" }
}

async function statsOf(s: Store, userId: string): Promise<ProfileStats> {
  const completed = await s.find("bookings", { userId, status: "COMPLETED" })
  const usages = await s.find("usages", { bookingId: { in: completed.map((b) => b.bookingId) }, status: "COMPLETED" })
  return {
    followers: await s.count("follows", { followeeId: userId }),
    following: await s.count("follows", { followerId: userId }),
    visitedFacilities: new Set(usages.map((x) => x.facilityId)).size,
    reviews: await s.count("reviews", { userId, status: "PUBLISHED" }),
  }
}

async function profileRes(ctx: Ctx, s: Store, viewerId: string, userId: string): Promise<PublicProfileRes & { profile: UserProfile }> {
  const u = await activeUser(s, userId)
  const p = (await profilesOf(s, [u])).get(userId)!
  return {
    user: publicUser(ctx, u, p),
    profile: { ...p, displayName: u.displayName },
    stats: await statsOf(s, userId),
    isMe: viewerId === userId,
    followedByMe: viewerId !== userId && !!(await s.get("follows", { followerId: viewerId, followeeId: userId })),
  }
}

/** 공개 프로필 응답에서 내 전용 필드(avatarRef 등 원본 키)를 뺀다 */
function toPublic(r: PublicProfileRes & { profile: UserProfile }): PublicProfileRes {
  return { ...r, profile: { regionCode: r.profile.regionCode, favoriteSports: r.profile.favoriteSports } }
}

// ── 피드 아이템 합성 ─────────────────────────────────────
/** 커서 = "<createdAt>~<reviewId>" (createdAt 내림차순, 같은 시각이면 reviewId 내림차순) */
function cursorOf(r: Pick<Review, "createdAt" | "reviewId">): string {
  return `${r.createdAt}~${r.reviewId}`
}
function pageReviews(reviews: Review[], cursor: string | null | undefined, size = FEED_PAGE_SIZE): { page: Review[]; nextCursor: string | null } {
  const sorted = [...reviews].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.reviewId.localeCompare(a.reviewId))
  let start = 0
  if (cursor) {
    const [at, id] = cursor.split("~")
    if (!at || !id) throw new OwndError("VALIDATION_FAILED", "cursor 형식이 올바르지 않아요.")
    start = sorted.findIndex((r) => r.createdAt < at || (r.createdAt === at && r.reviewId < id))
    if (start < 0) start = sorted.length
  }
  const page = sorted.slice(start, start + size)
  const nextCursor = start + size < sorted.length && page.length ? cursorOf(page[page.length - 1]) : null
  return { page, nextCursor }
}

export async function feedItems(ctx: Ctx, s: Store, viewerId: string, reviews: Review[]): Promise<FeedItem[]> {
  if (!reviews.length) return []
  const reviewIds = reviews.map((r) => r.reviewId)
  const users = await s.find("users", { userId: { in: [...new Set(reviews.map((r) => r.userId))] } })
  const userMap = new Map(users.map((u) => [u.userId, u]))
  const profiles = await profilesOf(s, users)
  const facilities = new Map((await s.find("facilities", { facilityId: { in: [...new Set(reviews.map((r) => r.facilityId))] } })).map((f) => [f.facilityId, f]))
  const ratings = new Map<string, { ratingAvg: number | null; reviewCount: number }>()
  for (const fid of facilities.keys()) ratings.set(fid, await ratingOf(s, fid))
  const spaces = new Map((await s.find("spaces", { spaceId: { in: [...new Set(reviews.map((r) => r.spaceId))] } })).map((x) => [x.spaceId, x]))
  const bookings = new Map((await s.find("bookings", { bookingId: { in: reviews.map((r) => r.bookingId) } })).map((b) => [b.bookingId, b]))
  const likes = await s.find("reviewLikes", { reviewId: { in: reviewIds } })
  const comments = await s.find("reviewComments", { reviewId: { in: reviewIds }, deletedAt: null })
  const myFollows = new Set((await s.find("follows", { followerId: viewerId })).map((f) => f.followeeId))
  const mySaved = new Set((await s.find("savedFacilities", { userId: viewerId })).map((x) => x.facilityId))
  return reviews.map((r) => {
    const u = userMap.get(r.userId)!
    const f = facilities.get(r.facilityId)!
    const rating = ratings.get(r.facilityId)!
    return {
      review: { reviewId: r.reviewId, bookingId: r.bookingId, facilityId: r.facilityId, spaceId: r.spaceId, rating: r.rating, tags: r.tags, body: r.body, createdAt: r.createdAt, reply: r.reply },
      author: publicUser(ctx, u, profiles.get(u.userId)),
      facility: { facilityId: f.facilityId, name: f.name, regionLabel: f.regionLabel, sports: f.sports, imageUrls: imageUrls(ctx, f), ratingAvg: rating.ratingAvg, reviewCount: rating.reviewCount },
      spaceName: spaces.get(r.spaceId)?.name ?? "",
      visitedAt: bookings.get(r.bookingId)?.slotStartsAt ?? r.createdAt,
      photoUrls: (r.photoRefs ?? []).map((k) => ctx.storage.publicUrl(k)),
      likeCount: likes.filter((l) => l.reviewId === r.reviewId).length,
      commentCount: comments.filter((c) => c.reviewId === r.reviewId).length,
      likedByMe: likes.some((l) => l.reviewId === r.reviewId && l.userId === viewerId),
      authorFollowedByMe: myFollows.has(r.userId),
      facilitySavedByMe: mySaved.has(r.facilityId),
    }
  })
}

// ── 피드 ─────────────────────────────────────────────────
/**
 * recommended(D22): 내 활동 지역 또는 관심 종목이 맞는 시설의 공개 리뷰(내 것 제외), 최신순.
 *   프로필에 지역·종목이 하나도 없으면 전체 공개 리뷰(내 것 제외) — 빈 피드 대신 최신 후기를 보여준다.
 * following: 내가 팔로우한 사람의 공개 리뷰, 최신순.
 */
export async function feed(ctx: Ctx, viewerId: string, tab: string, cursor?: string | null): Promise<FeedRes> {
  if (tab !== "recommended" && tab !== "following") throw new OwndError("VALIDATION_FAILED", "tab은 recommended 또는 following이에요.")
  return ctx.repo.read(async (s) => {
    let reviews: Review[]
    if (tab === "following") {
      const followees = (await s.find("follows", { followerId: viewerId })).map((f) => f.followeeId)
      reviews = await s.find("reviews", { status: "PUBLISHED", userId: { in: followees } })
    } else {
      const me = await activeUser(s, viewerId)
      const p = (await profilesOf(s, [me])).get(viewerId)!
      const all = await s.find("reviews", { status: "PUBLISHED", userId: { ne: viewerId } })
      if (!p.regionCode && !p.favoriteSports.length) reviews = all
      else {
        const facilities = await s.find("facilities", { facilityId: { in: [...new Set(all.map((r) => r.facilityId))] } })
        const match = new Set(
          facilities.filter((f) => f.regionCode === p.regionCode || f.sports.some((sp) => p.favoriteSports.includes(sp))).map((f) => f.facilityId),
        )
        reviews = all.filter((r) => match.has(r.facilityId))
      }
    }
    const { page, nextCursor } = pageReviews(reviews, cursor)
    return { items: await feedItems(ctx, s, viewerId, page), nextCursor }
  })
}

export async function facilityReviews(ctx: Ctx, viewerId: string, facilityId: string, cursor?: string | null): Promise<FeedRes> {
  return ctx.repo.read(async (s) => {
    await mustGet(s.get("facilities", { facilityId }), "시설", { facilityId })
    const { page, nextCursor } = pageReviews(await s.find("reviews", { facilityId, status: "PUBLISHED" }), cursor)
    return { items: await feedItems(ctx, s, viewerId, page), nextCursor }
  })
}

export async function userReviews(ctx: Ctx, viewerId: string, userId: string, cursor?: string | null): Promise<FeedRes> {
  return ctx.repo.read(async (s) => {
    await activeUser(s, userId)
    const { page, nextCursor } = pageReviews(await s.find("reviews", { userId, status: "PUBLISHED" }), cursor)
    return { items: await feedItems(ctx, s, viewerId, page), nextCursor }
  })
}

// ── 프로필·팔로우 ────────────────────────────────────────
export async function userProfile(ctx: Ctx, viewerId: string, userId: string): Promise<PublicProfileRes> {
  return ctx.repo.read(async (s) => toPublic(await profileRes(ctx, s, viewerId, userId)))
}

export async function myProfile(ctx: Ctx, viewerId: string): Promise<PublicProfileRes & { profile: UserProfile }> {
  return ctx.repo.read((s) => profileRes(ctx, s, viewerId, viewerId))
}

export async function updateMyProfile(ctx: Ctx, viewerId: string, req: UpdateProfileReq): Promise<PublicProfileRes> {
  const at = nowIso(ctx)
  const body = (req ?? {}) as UpdateProfileReq
  let displayName: string | undefined
  if (body.displayName !== undefined) {
    if (typeof body.displayName !== "string" || !body.displayName.trim()) throw new OwndError("VALIDATION_FAILED", "닉네임을 입력해주세요.", { field: "displayName" })
    displayName = body.displayName.trim()
    if (displayName.length > DISPLAY_NAME_MAX) throw new OwndError("VALIDATION_FAILED", `닉네임은 ${DISPLAY_NAME_MAX}자 이하로 입력해주세요.`, { field: "displayName" })
  }
  let bio: string | undefined
  if (body.bio !== undefined) {
    if (typeof body.bio !== "string") throw new OwndError("VALIDATION_FAILED", "소개 형식이 올바르지 않아요.", { field: "bio" })
    bio = body.bio.trim()
    if (bio.length > BIO_MAX) throw new OwndError("VALIDATION_FAILED", `소개는 ${BIO_MAX}자 이하로 입력해주세요.`, { field: "bio" })
  }
  if (body.regionCode !== undefined && body.regionCode !== null && !REGIONS[body.regionCode])
    throw new OwndError("VALIDATION_FAILED", "선택할 수 없는 지역이에요.", { field: "regionCode" })
  let sports: string[] | undefined
  if (body.favoriteSports !== undefined) {
    if (!Array.isArray(body.favoriteSports) || !body.favoriteSports.every((x) => typeof x === "string" && !!SPORTS[x]))
      throw new OwndError("VALIDATION_FAILED", "선택할 수 없는 종목이 있어요.", { field: "favoriteSports" })
    sports = [...new Set(body.favoriteSports)]
    if (sports.length > Object.keys(SPORTS).length) throw new OwndError("VALIDATION_FAILED", "관심 종목이 너무 많아요.", { field: "favoriteSports" })
  }
  await ctx.repo.tx(async (s) => {
    const u = await activeUser(s, viewerId)
    if (displayName !== undefined && displayName !== u.displayName) await s.update("users", { userId: viewerId }, { displayName, updatedAt: at })
    const cur = (await s.get("userProfiles", { userId: viewerId })) ?? defaultProfile(u)
    await s.upsert("userProfiles", {
      ...cur,
      bio: bio ?? cur.bio,
      regionCode: body.regionCode !== undefined ? body.regionCode : cur.regionCode,
      favoriteSports: sports ?? cur.favoriteSports,
      updatedAt: at,
    })
  })
  return userProfile(ctx, viewerId, viewerId)
}

export async function follow(ctx: Ctx, viewerId: string, userId: string): Promise<PublicProfileRes> {
  if (viewerId === userId) throw new OwndError("VALIDATION_FAILED", "자기 자신은 팔로우할 수 없어요.")
  const at = nowIso(ctx)
  await ctx.repo.tx(async (s) => {
    await activeUser(s, userId)
    await s.insertIgnore("follows", { followerId: viewerId, followeeId: userId, createdAt: at }) // 이미 팔로우 중이면 그대로(멱등)
  })
  return userProfile(ctx, viewerId, userId)
}

export async function unfollow(ctx: Ctx, viewerId: string, userId: string): Promise<PublicProfileRes> {
  if (viewerId === userId) throw new OwndError("VALIDATION_FAILED", "자기 자신은 팔로우할 수 없어요.")
  await ctx.repo.tx(async (s) => {
    await activeUser(s, userId)
    await s.remove("follows", { followerId: viewerId, followeeId: userId })
  })
  return userProfile(ctx, viewerId, userId)
}

async function relationList(ctx: Ctx, viewerId: string, userId: string, kind: "followers" | "following"): Promise<{ items: Array<PublicUser & { followedByMe: boolean }> }> {
  return ctx.repo.read(async (s) => {
    await activeUser(s, userId)
    const rows =
      kind === "followers"
        ? (await s.find("follows", { followeeId: userId }, { orderBy: [["createdAt", "desc"]] })).map((f) => f.followerId)
        : (await s.find("follows", { followerId: userId }, { orderBy: [["createdAt", "desc"]] })).map((f) => f.followeeId)
    const users = (await s.find("users", { userId: { in: rows }, status: "ACTIVE" }))
    const byId = new Map(users.map((u) => [u.userId, u]))
    const profiles = await profilesOf(s, users)
    const mine = new Set((await s.find("follows", { followerId: viewerId })).map((f) => f.followeeId))
    return {
      items: rows.filter((id) => byId.has(id)).map((id) => ({ ...publicUser(ctx, byId.get(id)!, profiles.get(id)), followedByMe: mine.has(id) })),
    }
  })
}
export const followers = (ctx: Ctx, viewerId: string, userId: string) => relationList(ctx, viewerId, userId, "followers")
export const following = (ctx: Ctx, viewerId: string, userId: string) => relationList(ctx, viewerId, userId, "following")

// ── 좋아요·댓글 ──────────────────────────────────────────
async function publishedReview(s: Store, reviewId: string): Promise<Review> {
  const r = await s.get("reviews", { reviewId })
  if (!r || r.status !== "PUBLISHED") throw new OwndError("NOT_FOUND", "후기를 찾을 수 없어요.", { reviewId })
  return r
}

async function likeState(s: Store, viewerId: string, reviewId: string): Promise<{ likeCount: number; likedByMe: boolean }> {
  return { likeCount: await s.count("reviewLikes", { reviewId }), likedByMe: !!(await s.get("reviewLikes", { reviewId, userId: viewerId })) }
}

export async function likeReview(ctx: Ctx, viewerId: string, reviewId: string): Promise<{ likeCount: number; likedByMe: boolean }> {
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await publishedReview(s, reviewId)
    await s.insertIgnore("reviewLikes", { reviewId, userId: viewerId, createdAt: at })
    return likeState(s, viewerId, reviewId)
  })
}

export async function unlikeReview(ctx: Ctx, viewerId: string, reviewId: string): Promise<{ likeCount: number; likedByMe: boolean }> {
  return ctx.repo.tx(async (s) => {
    await publishedReview(s, reviewId)
    await s.remove("reviewLikes", { reviewId, userId: viewerId })
    return likeState(s, viewerId, reviewId)
  })
}

export async function listComments(ctx: Ctx, viewerId: string, reviewId: string): Promise<{ items: CommentView[] }> {
  return ctx.repo.read(async (s) => {
    await publishedReview(s, reviewId)
    const rows = await s.find("reviewComments", { reviewId, deletedAt: null }, { orderBy: [["createdAt", "asc"]] })
    const users = await s.find("users", { userId: { in: [...new Set(rows.map((c) => c.userId))] } })
    const byId = new Map(users.map((u) => [u.userId, u]))
    const profiles = await profilesOf(s, users)
    return {
      items: rows
        .filter((c) => byId.has(c.userId))
        .map((c) => ({ commentId: c.commentId, reviewId: c.reviewId, body: c.body, createdAt: c.createdAt, author: publicUser(ctx, byId.get(c.userId)!, profiles.get(c.userId)), mine: c.userId === viewerId })),
    }
  })
}

export async function addComment(ctx: Ctx, viewerId: string, reviewId: string, body: unknown): Promise<CommentView> {
  if (typeof body !== "string") throw new OwndError("VALIDATION_FAILED", "댓글을 입력해주세요.", { field: "body" })
  const text = body.trim()
  if (text.length < 1) throw new OwndError("VALIDATION_FAILED", "댓글을 입력해주세요.", { field: "body" })
  if (text.length > COMMENT_MAX) throw new OwndError("VALIDATION_FAILED", `댓글은 ${COMMENT_MAX}자 이하로 입력해주세요.`, { field: "body" })
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await publishedReview(s, reviewId)
    const u = await activeUser(s, viewerId)
    const row = { commentId: newId("comment"), reviewId, userId: viewerId, body: text, createdAt: at, deletedAt: null }
    await s.insert("reviewComments", row)
    const p = (await profilesOf(s, [u])).get(viewerId)
    return { commentId: row.commentId, reviewId, body: text, createdAt: at, author: publicUser(ctx, u, p), mine: true }
  })
}

export async function deleteComment(ctx: Ctx, viewerId: string, commentId: string): Promise<{ ok: true }> {
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    const c = await mustGet(s.get("reviewComments", { commentId }), "댓글", { commentId })
    if (c.userId !== viewerId) throw new OwndError("FORBIDDEN", "내 댓글만 삭제할 수 있어요.")
    if (!c.deletedAt) await s.update("reviewComments", { commentId }, { deletedAt: at }) // 이미 삭제됐으면 그대로(멱등)
    return { ok: true as const }
  })
}

// ── 저장한 장소 ──────────────────────────────────────────
export async function savedFacilities(ctx: Ctx, viewerId: string): Promise<{ items: FacilitySummary[] }> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    const saved = await s.find("savedFacilities", { userId: viewerId }, { orderBy: [["createdAt", "desc"]] })
    const facilities = new Map((await s.find("facilities", { facilityId: { in: saved.map((x) => x.facilityId) }, status: "ACTIVE" })).map((f) => [f.facilityId, f]))
    const ordered = saved.map((x) => facilities.get(x.facilityId)).filter((f): f is Facility => !!f)
    return { items: await facilitySummaries(ctx, s, ordered, now) }
  })
}

export async function saveFacility(ctx: Ctx, viewerId: string, facilityId: string): Promise<{ saved: boolean }> {
  const at = nowIso(ctx)
  return ctx.repo.tx(async (s) => {
    await mustGet(s.get("facilities", { facilityId }), "시설", { facilityId })
    await s.insertIgnore("savedFacilities", { userId: viewerId, facilityId, createdAt: at })
    return { saved: true }
  })
}

export async function unsaveFacility(ctx: Ctx, viewerId: string, facilityId: string): Promise<{ saved: boolean }> {
  return ctx.repo.tx(async (s) => {
    await mustGet(s.get("facilities", { facilityId }), "시설", { facilityId })
    await s.remove("savedFacilities", { userId: viewerId, facilityId })
    return { saved: false }
  })
}

// ── 리뷰 사진 업로드 ─────────────────────────────────────
/** base64 → 바이트(브라우저·Node 공통 API만 사용) */
function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "")
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) throw new OwndError("VALIDATION_FAILED", "사진 데이터(base64) 형식이 올바르지 않아요.")
  // 디코딩 전 크기 상한(5MB → base64 약 6.67MB)
  if (clean.length > Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 4) throw new OwndError("VALIDATION_FAILED", "사진은 2.5MB 이하만 올릴 수 있어요.")
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function uploadReviewPhoto(ctx: Ctx, viewerId: string, req: UploadPhotoReq): Promise<{ photoRef: string; url: string }> {
  return putUploadedPhoto(ctx, reviewPhotoPrefixOf(viewerId), req)
}

/** 사진 한 장 검사(형식·크기·파일 내용) 후 prefix 아래에 저장. 리뷰·커뮤니티 사진이 같이 쓴다 */
export async function putUploadedPhoto(ctx: Ctx, prefix: string, req: UploadPhotoReq): Promise<{ photoRef: string; url: string }> {
  const t = PHOTO_TYPES[req?.contentType as UploadPhotoReq["contentType"]]
  if (!t) throw new OwndError("VALIDATION_FAILED", "JPEG·PNG·WEBP 사진만 올릴 수 있어요.", { field: "contentType" })
  if (typeof req.base64 !== "string" || !req.base64) throw new OwndError("VALIDATION_FAILED", "사진 데이터가 없어요.", { field: "base64" })
  const bytes = decodeBase64(req.base64)
  if (!bytes.length) throw new OwndError("VALIDATION_FAILED", "사진 데이터가 없어요.", { field: "base64" })
  if (bytes.length > MAX_PHOTO_BYTES) throw new OwndError("VALIDATION_FAILED", "사진은 2.5MB 이하만 올릴 수 있어요.")
  if (!t.magic(bytes)) throw new OwndError("VALIDATION_FAILED", "파일 내용이 선택한 사진 형식과 달라요.", { field: "contentType" })
  const key = `${prefix}${newUuid()}.${t.ext}`
  await ctx.storage.put({ key, body: bytes, contentType: req.contentType, retentionDays: null })
  return { photoRef: key, url: ctx.storage.publicUrl(key) }
}

/** 리뷰 작성 시 photoRefs 검증: 최대 4장, 본인이 올린 키(접두사)이고 실제로 저장돼 있어야 한다 */
export async function validatePhotoRefs(ctx: Ctx, userId: string, refs: unknown): Promise<string[]> {
  if (refs === undefined || refs === null) return []
  if (!Array.isArray(refs) || !refs.every((x) => typeof x === "string")) throw new OwndError("VALIDATION_FAILED", "사진 목록 형식이 올바르지 않아요.", { field: "photoRefs" })
  const list = [...new Set(refs as string[])]
  if (list.length > MAX_REVIEW_PHOTOS) throw new OwndError("VALIDATION_FAILED", `사진은 최대 ${MAX_REVIEW_PHOTOS}장까지 올릴 수 있어요.`, { field: "photoRefs" })
  const prefix = reviewPhotoPrefixOf(userId)
  for (const k of list) {
    if (!k.startsWith(prefix) || k.includes("..")) throw new OwndError("FORBIDDEN", "내가 올린 사진만 후기에 붙일 수 있어요.", { photoRef: k })
    if (!(await ctx.storage.get(k))) throw new OwndError("VALIDATION_FAILED", "올린 사진을 찾을 수 없어요. 다시 올려주세요.", { photoRef: k })
  }
  return list
}

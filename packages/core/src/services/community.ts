// 커뮤니티 게시판(v11): 글(제목·본문 구분, 사진 최대 10장)·이모지 반응·댓글. 사용자 = Google 계정에 연결된 OWND userId.
import { COMMUNITY_REACTIONS, type CommunityCategory, type CommunityCommentView, type CommunityPostView, type CommunityReaction, type PublicUser, type ReactionCount, type UploadPhotoReq } from "../contract/social.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import type { Store } from "../ports/repository.ts"
import { type Ctx, nowIso } from "./context.ts"
import { putUploadedPhoto } from "./social.ts"

const CATEGORIES: CommunityCategory[] = ["FREE", "WORKOUT_PARTNER", "QUESTION", "INFORMATION"]
const POST_PAGE_SIZE = 20
export const MAX_COMMUNITY_PHOTOS = 10
/** 커뮤니티 사진 객체 키 접두사. 사용자 ID가 들어가 "본인이 올린 사진"을 키만으로 검증한다 */
export const COMMUNITY_PHOTO_PREFIX = "uploads/community-photos/"
export const communityPhotoPrefixOf = (userId: string) => `${COMMUNITY_PHOTO_PREFIX}${userId}/`

async function publicAuthor(ctx: Ctx, store: Store, userId: string): Promise<PublicUser> {
  const user = await store.get("users", { userId })
  if (!user || user.status !== "ACTIVE") throw new OwndError("NOT_FOUND", "사용자를 찾을 수 없어요.", { userId })
  const profile = await store.get("userProfiles", { userId })
  return {
    userId,
    displayName: user.displayName,
    avatarUrl: profile?.avatarRef ? ctx.storage.publicUrl(profile.avatarRef) : null,
    bio: profile?.bio ?? "",
  }
}

async function postView(ctx: Ctx, store: Store, viewerId: string, postId: string): Promise<CommunityPostView> {
  const post = await store.get("communityPosts", { postId })
  if (!post || post.deletedAt) throw new OwndError("NOT_FOUND", "게시글을 찾을 수 없어요.", { postId })
  // 차례로 조회(PostgreSQL 연결 하나에 동시 질의를 걸지 않게)
  const author = await publicAuthor(ctx, store, post.authorId)
  const photos = await store.find("communityPostPhotos", { postId }, { orderBy: [["position", "asc"]] })
  const reactions = await reactionCounts(store, viewerId, postId)
  const commentCount = await store.count("communityPostComments", { postId, deletedAt: null })
  return { ...post, author, photoUrls: photos.map((p) => ctx.storage.publicUrl(p.photoRef)), reactions, commentCount }
}

/** 정해진 이모지 순서로, 하나 이상 달린 반응만 */
async function reactionCounts(store: Store, viewerId: string, postId: string): Promise<ReactionCount[]> {
  const rows = await store.find("communityPostReactions", { postId })
  return COMMUNITY_REACTIONS.map((emoji) => {
    const of = rows.filter((r) => r.emoji === emoji)
    return { emoji, count: of.length, mine: of.some((r) => r.userId === viewerId) }
  }).filter((r) => r.count > 0)
}

export async function uploadCommunityPhoto(ctx: Ctx, userId: string, req: UploadPhotoReq): Promise<{ photoRef: string; url: string }> {
  return putUploadedPhoto(ctx, communityPhotoPrefixOf(userId), req)
}

/** 글쓰기 photoRefs 검증: 최대 10장, 내가 올린 키(접두사)이고 실제로 저장돼 있어야 한다. 순서 유지·중복 제거 */
async function validateCommunityPhotos(ctx: Ctx, userId: string, refs: unknown): Promise<string[]> {
  if (refs === undefined || refs === null) return []
  if (!Array.isArray(refs) || !refs.every((x) => typeof x === "string")) throw new OwndError("VALIDATION_FAILED", "사진 목록 형식이 올바르지 않아요.", { field: "photoRefs" })
  const list = [...new Set(refs as string[])]
  if (list.length > MAX_COMMUNITY_PHOTOS) throw new OwndError("VALIDATION_FAILED", `사진은 최대 ${MAX_COMMUNITY_PHOTOS}장까지 올릴 수 있어요.`, { field: "photoRefs" })
  const prefix = communityPhotoPrefixOf(userId)
  for (const key of list) {
    if (!key.startsWith(prefix) || key.includes("..")) throw new OwndError("FORBIDDEN", "내가 올린 사진만 붙일 수 있어요.", { photoRef: key })
    if (!(await ctx.storage.get(key))) throw new OwndError("VALIDATION_FAILED", "올린 사진을 찾을 수 없어요. 다시 올려주세요.", { photoRef: key })
  }
  return list
}

export async function createPost(ctx: Ctx, authorId: string, input: { category: unknown; title: unknown; body: unknown; photoRefs?: unknown }): Promise<CommunityPostView> {
  const category = input?.category
  const title = input?.title
  const body = input?.body
  if (typeof category !== "string" || !CATEGORIES.includes(category as CommunityCategory))
    throw new OwndError("VALIDATION_FAILED", "게시글 분류를 선택해주세요.", { field: "category" })
  if (typeof title !== "string" || !title.trim() || title.trim().length > 80)
    throw new OwndError("VALIDATION_FAILED", "제목은 1~80자로 입력해주세요.", { field: "title" })
  if (typeof body !== "string" || !body.trim() || body.trim().length > 2000)
    throw new OwndError("VALIDATION_FAILED", "내용은 1~2000자로 입력해주세요.", { field: "body" })
  const photoRefs = await validateCommunityPhotos(ctx, authorId, input?.photoRefs)
  const createdAt = nowIso(ctx)
  const postId = newId("communityPost")
  await ctx.repo.tx(async (store) => {
    await publicAuthor(ctx, store, authorId)
    await store.insert("communityPosts", {
      postId,
      authorId,
      category: category as CommunityCategory,
      title: title.trim(),
      body: body.trim(),
      createdAt,
      updatedAt: createdAt,
      deletedAt: null,
    })
    for (const [position, photoRef] of photoRefs.entries()) await store.insert("communityPostPhotos", { postId, position, photoRef })
  })
  return ctx.repo.read((store) => postView(ctx, store, authorId, postId))
}

export async function listPosts(ctx: Ctx, viewerId: string, category?: CommunityCategory, cursor?: string | null): Promise<{ items: CommunityPostView[]; nextCursor: string | null }> {
  if (category && !CATEGORIES.includes(category)) throw new OwndError("VALIDATION_FAILED", "게시글 분류가 올바르지 않아요.")
  return ctx.repo.read(async (store) => {
    let rows = await store.find("communityPosts", { deletedAt: null, ...(category ? { category } : {}) }, { orderBy: [["createdAt", "desc"]] })
    if (cursor) rows = rows.filter((row) => row.createdAt < cursor)
    const page = rows.slice(0, POST_PAGE_SIZE)
    const nextCursor = rows.length > POST_PAGE_SIZE ? page.at(-1)?.createdAt ?? null : null
    const items: CommunityPostView[] = []
    for (const row of page) items.push(await postView(ctx, store, viewerId, row.postId))
    return { items, nextCursor }
  })
}

export async function listMyPosts(ctx: Ctx, viewerId: string, cursor?: string | null): Promise<{ items: CommunityPostView[]; nextCursor: string | null }> {
  return ctx.repo.read(async (store) => {
    let rows = await store.find("communityPosts", { authorId: viewerId, deletedAt: null }, { orderBy: [["createdAt", "desc"]] })
    if (cursor) rows = rows.filter((row) => row.createdAt < cursor)
    const page = rows.slice(0, POST_PAGE_SIZE)
    const nextCursor = rows.length > POST_PAGE_SIZE ? page.at(-1)?.createdAt ?? null : null
    const items: CommunityPostView[] = []
    for (const row of page) items.push(await postView(ctx, store, viewerId, row.postId))
    return { items, nextCursor }
  })
}

export async function getPost(ctx: Ctx, viewerId: string, postId: string): Promise<CommunityPostView> {
  return ctx.repo.read((store) => postView(ctx, store, viewerId, postId))
}

export async function updatePost(ctx: Ctx, authorId: string, postId: string, input: { category: unknown; title: unknown; body: unknown }): Promise<CommunityPostView> {
  const category = input?.category
  const title = input?.title
  const body = input?.body
  if (typeof category !== "string" || !CATEGORIES.includes(category as CommunityCategory))
    throw new OwndError("VALIDATION_FAILED", "게시글 분류를 선택해주세요.", { field: "category" })
  if (typeof title !== "string" || !title.trim() || title.trim().length > 80)
    throw new OwndError("VALIDATION_FAILED", "제목은 1~80자로 입력해주세요.", { field: "title" })
  if (typeof body !== "string" || !body.trim() || body.trim().length > 2000)
    throw new OwndError("VALIDATION_FAILED", "내용은 1~2000자로 입력해주세요.", { field: "body" })
  const updatedAt = nowIso(ctx)
  await ctx.repo.tx(async (store) => {
    const post = await store.get("communityPosts", { postId })
    if (!post || post.deletedAt) throw new OwndError("NOT_FOUND", "게시글을 찾을 수 없어요.", { postId })
    if (post.authorId !== authorId) throw new OwndError("FORBIDDEN", "내 게시글만 수정할 수 있어요.")
    await store.update("communityPosts", { postId }, { category: category as CommunityCategory, title: title.trim(), body: body.trim(), updatedAt })
  })
  return ctx.repo.read((store) => postView(ctx, store, authorId, postId))
}

/** 이모지 반응 달기(on=true)/떼기(on=false). 같은 요청을 다시 보내도 결과가 같다 */
export async function reactToPost(ctx: Ctx, userId: string, postId: string, input: { emoji?: unknown; on?: unknown }): Promise<{ reactions: ReactionCount[] }> {
  const emoji = input?.emoji
  if (typeof emoji !== "string" || !(COMMUNITY_REACTIONS as readonly string[]).includes(emoji)) throw new OwndError("VALIDATION_FAILED", "지원하지 않는 반응이에요.", { field: "emoji" })
  if (typeof input?.on !== "boolean") throw new OwndError("VALIDATION_FAILED", "반응을 달지 뗄지 알려주세요.", { field: "on" })
  const createdAt = nowIso(ctx)
  return ctx.repo.tx(async (store) => {
    const post = await store.get("communityPosts", { postId })
    if (!post || post.deletedAt) throw new OwndError("NOT_FOUND", "게시글을 찾을 수 없어요.", { postId })
    const key = { postId, userId, emoji: emoji as CommunityReaction }
    if (input.on) await store.insertIgnore("communityPostReactions", { ...key, createdAt })
    else await store.remove("communityPostReactions", key)
    return { reactions: await reactionCounts(store, userId, postId) }
  })
}

export async function postComments(ctx: Ctx, viewerId: string, postId: string): Promise<{ items: CommunityCommentView[] }> {
  return ctx.repo.read(async (store) => {
    const post = await store.get("communityPosts", { postId })
    if (!post || post.deletedAt) throw new OwndError("NOT_FOUND", "게시글을 찾을 수 없어요.", { postId })
    const rows = await store.find("communityPostComments", { postId, deletedAt: null }, { orderBy: [["createdAt", "asc"]] })
    const items: CommunityCommentView[] = []
    for (const row of rows) items.push({ ...row, author: await publicAuthor(ctx, store, row.userId), mine: row.userId === viewerId })
    return { items }
  })
}

export async function addPostComment(ctx: Ctx, userId: string, postId: string, body: unknown): Promise<CommunityCommentView> {
  if (typeof body !== "string" || !body.trim() || body.trim().length > 300)
    throw new OwndError("VALIDATION_FAILED", "댓글은 1~300자로 입력해주세요.", { field: "body" })
  const createdAt = nowIso(ctx)
  const commentId = newId("communityComment")
  return ctx.repo.tx(async (store) => {
    const post = await store.get("communityPosts", { postId })
    if (!post || post.deletedAt) throw new OwndError("NOT_FOUND", "게시글을 찾을 수 없어요.", { postId })
    const author = await publicAuthor(ctx, store, userId)
    const row = { commentId, postId, userId, body: body.trim(), createdAt, deletedAt: null }
    await store.insert("communityPostComments", row)
    return { ...row, author, mine: true }
  })
}

export async function deletePostComment(ctx: Ctx, userId: string, postId: string, commentId: string): Promise<{ ok: true }> {
  const deletedAt = nowIso(ctx)
  return ctx.repo.tx(async (store) => {
    const comment = await store.get("communityPostComments", { commentId })
    if (!comment || comment.postId !== postId) throw new OwndError("NOT_FOUND", "댓글을 찾을 수 없어요.", { commentId })
    if (comment.userId !== userId) throw new OwndError("FORBIDDEN", "내 댓글만 삭제할 수 있어요.")
    if (!comment.deletedAt) await store.update("communityPostComments", { commentId }, { deletedAt })
    return { ok: true as const }
  })
}

export async function deletePost(ctx: Ctx, userId: string, postId: string): Promise<{ ok: true }> {
  const deletedAt = nowIso(ctx)
  return ctx.repo.tx(async (store) => {
    const post = await store.get("communityPosts", { postId })
    if (!post) throw new OwndError("NOT_FOUND", "게시글을 찾을 수 없어요.", { postId })
    if (post.authorId !== userId) throw new OwndError("FORBIDDEN", "내 게시글만 삭제할 수 있어요.")
    if (!post.deletedAt) await store.update("communityPosts", { postId }, { deletedAt, updatedAt: deletedAt })
    return { ok: true as const }
  })
}

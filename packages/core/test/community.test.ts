import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import * as community from "../src/services/community.ts"
import { makeEnv } from "./helpers.ts"

test("community posts are listed, created by the caller, and commented", async () => {
  const env = await makeEnv()
  const created = await community.createPost(env.ctx, "usr_a", { category: "FREE", title: "테스트", body: "운동 같이 해요" })
  assert.equal(created.author.userId, "usr_a")
  assert.equal(created.body, "운동 같이 해요")
  assert.equal((await community.listPosts(env.ctx, "usr_b")).items[0]?.postId, created.postId)
  assert.deepEqual(created.photoUrls, [])
  assert.deepEqual(created.reactions, [])
  const comment = await community.addPostComment(env.ctx, "usr_b", created.postId, "저도요")
  assert.equal(comment.body, "저도요")
  assert.equal((await community.postComments(env.ctx, "usr_a", created.postId)).items.length, 1)
})

test("community posts can be edited only by their author while keeping attached photos", async () => {
  const env = await makeEnv()
  const photo = await community.uploadCommunityPhoto(env.ctx, "usr_a", { contentType: "image/png", base64: PNG_1PX })
  const post = await community.createPost(env.ctx, "usr_a", { category: "FREE", title: "처음 제목", body: "처음 내용", photoRefs: [photo.photoRef] })

  await assert.rejects(
    community.updatePost(env.ctx, "usr_b", post.postId, { category: "QUESTION", title: "수정 제목", body: "수정 내용" }),
    (e: unknown) => e instanceof OwndError && e.code === "FORBIDDEN",
  )
  const updated = await community.updatePost(env.ctx, "usr_a", post.postId, { category: "QUESTION", title: " 수정 제목 ", body: " 수정 내용 " })
  assert.equal(updated.category, "QUESTION")
  assert.equal(updated.title, "수정 제목")
  assert.equal(updated.body, "수정 내용")
  assert.deepEqual(updated.photoUrls, [photo.url])
  assert.ok(updated.updatedAt >= post.updatedAt)
})

test("my community posts list only the caller's non-deleted posts", async () => {
  const env = await makeEnv()
  const mine = await community.createPost(env.ctx, "usr_a", { category: "FREE", title: "내 글", body: "내 내용" })
  await community.createPost(env.ctx, "usr_b", { category: "FREE", title: "다른 글", body: "다른 내용" })

  assert.deepEqual((await community.listMyPosts(env.ctx, "usr_a")).items.map((post) => post.postId), [mine.postId])
  await community.deletePost(env.ctx, "usr_a", mine.postId)
  assert.deepEqual((await community.listMyPosts(env.ctx, "usr_a")).items, [])
})

test("community comments can be deleted only by their author and disappear from counts", async () => {
  const env = await makeEnv()
  const post = await community.createPost(env.ctx, "usr_a", { category: "QUESTION", title: "질문", body: "풋살화 추천?" })
  const comment = await community.addPostComment(env.ctx, "usr_b", post.postId, "이거요")
  await assert.rejects(community.deletePostComment(env.ctx, "usr_a", post.postId, comment.commentId), (e: unknown) => e instanceof OwndError && e.code === "FORBIDDEN")
  await assert.rejects(community.deletePostComment(env.ctx, "usr_b", "post_other", comment.commentId), (e: unknown) => e instanceof OwndError && e.code === "NOT_FOUND")
  assert.deepEqual(await community.deletePostComment(env.ctx, "usr_b", post.postId, comment.commentId), { ok: true })
  assert.deepEqual(await community.deletePostComment(env.ctx, "usr_b", post.postId, comment.commentId), { ok: true })
  assert.equal((await community.postComments(env.ctx, "usr_a", post.postId)).items.length, 0)
  assert.equal((await community.getPost(env.ctx, "usr_a", post.postId)).commentCount, 0)
  await assert.rejects(community.deletePost(env.ctx, "usr_b", post.postId), (e: unknown) => e instanceof OwndError && e.code === "FORBIDDEN")
  await community.deletePost(env.ctx, "usr_a", post.postId)
  assert.equal((await community.listPosts(env.ctx, "usr_b")).items.length, 0)
})

const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code

test("community photos: only my uploaded photos, kept in order, at most 10", async () => {
  const env = await makeEnv()
  const a = await community.uploadCommunityPhoto(env.ctx, "usr_a", { contentType: "image/png", base64: PNG_1PX })
  const b = await community.uploadCommunityPhoto(env.ctx, "usr_a", { contentType: "image/png", base64: PNG_1PX })
  assert.ok(a.photoRef.startsWith("uploads/community-photos/usr_a/"))
  const post = await community.createPost(env.ctx, "usr_a", { category: "INFORMATION", title: "사진", body: "구장 사진", photoRefs: [b.photoRef, a.photoRef, b.photoRef] })
  assert.deepEqual(post.photoUrls, [b.url, a.url], "순서 유지·중복 제거")
  const other = await community.uploadCommunityPhoto(env.ctx, "usr_b", { contentType: "image/png", base64: PNG_1PX })
  await assert.rejects(community.createPost(env.ctx, "usr_a", { category: "FREE", title: "t", body: "b", photoRefs: [other.photoRef] }), isCode("FORBIDDEN"))
  await assert.rejects(community.createPost(env.ctx, "usr_a", { category: "FREE", title: "t", body: "b", photoRefs: ["uploads/community-photos/usr_a/none.png"] }), isCode("VALIDATION_FAILED"))
  await assert.rejects(community.createPost(env.ctx, "usr_a", { category: "FREE", title: "t", body: "b", photoRefs: Array.from({ length: 11 }, (_, i) => `uploads/community-photos/usr_a/${i}.png`) }), isCode("VALIDATION_FAILED"))
  await assert.rejects(community.uploadCommunityPhoto(env.ctx, "usr_a", { contentType: "image/jpeg", base64: PNG_1PX }), isCode("VALIDATION_FAILED"))
})

test("community reactions: several emoji per person, idempotent on/off, counted per emoji in fixed order", async () => {
  const env = await makeEnv()
  const post = await community.createPost(env.ctx, "usr_a", { category: "FREE", title: "반응", body: "본문" })
  await community.reactToPost(env.ctx, "usr_b", post.postId, { emoji: "🔥", on: true })
  await community.reactToPost(env.ctx, "usr_b", post.postId, { emoji: "🔥", on: true })
  await community.reactToPost(env.ctx, "usr_b", post.postId, { emoji: "❤️", on: true })
  const res = await community.reactToPost(env.ctx, "usr_a", post.postId, { emoji: "🔥", on: true })
  assert.deepEqual(res.reactions, [{ emoji: "❤️", count: 1, mine: false }, { emoji: "🔥", count: 2, mine: true }])
  assert.deepEqual((await community.getPost(env.ctx, "usr_b", post.postId)).reactions, [{ emoji: "❤️", count: 1, mine: true }, { emoji: "🔥", count: 2, mine: true }])
  const off = await community.reactToPost(env.ctx, "usr_b", post.postId, { emoji: "🔥", on: false })
  assert.deepEqual(off.reactions, [{ emoji: "❤️", count: 1, mine: true }, { emoji: "🔥", count: 1, mine: false }])
  await assert.rejects(community.reactToPost(env.ctx, "usr_b", post.postId, { emoji: "💩", on: true }), isCode("VALIDATION_FAILED"))
  await assert.rejects(community.reactToPost(env.ctx, "usr_b", post.postId, { emoji: "🔥" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(community.reactToPost(env.ctx, "usr_b", "post_none", { emoji: "🔥", on: true }), isCode("NOT_FOUND"))
})

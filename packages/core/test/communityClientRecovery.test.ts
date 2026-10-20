import test from "node:test"
import assert from "node:assert/strict"
import { createApiClient } from "../src/client/index.ts"

// 실제 장애 조건: 사진·반응 확장 전 서버의 응답을 최신 앱에서 받는다.
const legacyPost = {
  postId: "post_legacy", authorId: "usr_test", category: "FREE", title: "기존 글", body: "내용",
  createdAt: "2026-10-18T00:00:00.000Z", updatedAt: "2026-10-18T00:00:00.000Z", deletedAt: null,
  author: { userId: "usr_test", displayName: "시험", avatarUrl: null, bio: "" }, commentCount: 0,
}

test("기존 서버의 게시글 목록·상세·작성 응답에도 사진·반응 배열을 보장한다", async () => {
  const original = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const list = String(input).endsWith("/community/posts") && init?.method === "GET"
    return Response.json(list ? { items: [legacyPost], nextCursor: null } : legacyPost)
  }
  try {
    const api = createApiClient({ baseUrl: "http://test.invalid/api", getAuth: () => ({ userId: "usr_test" }) })
    const list = await api.communityPosts()
    const detail = await api.communityPost(legacyPost.postId)
    const created = await api.createCommunityPost({ category: "FREE", title: "기존 글", body: "내용" })
    for (const post of [list.items[0], detail, created]) {
      // 홈 카드·상세 사진·반응 컴포넌트에서 사용하던 실제 연산.
      assert.equal(post.photoUrls[0], undefined)
      assert.equal(post.reactions.find((r) => r.mine), undefined)
      assert.deepEqual(post.photoUrls, [])
      assert.deepEqual(post.reactions, [])
      assert.equal(post.title, legacyPost.title)
    }
    assert.equal(list.nextCursor, null)
  } finally { globalThis.fetch = original }
})

test("현재 서버의 사진 순서와 이모지 반응은 그대로 유지한다", async () => {
  const original = globalThis.fetch
  const post = { ...legacyPost, photoUrls: ["/media/a.jpg", "/media/b.jpg"], reactions: [{ emoji: "🔥", count: 2, mine: true }] }
  globalThis.fetch = async () => Response.json(post)
  try {
    const api = createApiClient({ baseUrl: "http://test.invalid/api", getAuth: () => ({}) })
    assert.deepEqual(await api.communityPost(post.postId), post)
  } finally { globalThis.fetch = original }
})

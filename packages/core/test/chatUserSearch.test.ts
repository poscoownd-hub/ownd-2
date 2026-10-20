import { test } from "node:test"
import assert from "node:assert/strict"
import * as messaging from "../src/services/messaging.ts"
import { makeEnv } from "./helpers.ts"
import { OwndError } from "../src/contract/errors.ts"
import { updateMyProfile, userProfile } from "../src/services/social.ts"
import { classifyRoute, preparePublicRequest } from "../../../server/src/publicHttpApi.ts"

test("채팅 상대는 닉네임 부분 일치로 찾고 본인·비활성 계정은 제외한다", async () => {
  const env = await makeEnv()
  try {
    await env.repo.tx(async (s) => {
      const base = (await s.get("users", { userId: "usr_b" }))!
      await s.update("users", { userId: "usr_b" }, { displayName: "민수 Runner" })
      await s.insert("users", { ...base, userId: "usr_hidden", displayName: "민수 숨김", status: "SUSPENDED" })
      await s.insert("users", { ...base, userId: "usr_deleted", displayName: "민수 삭제", status: "DELETED" })
    })
    const before = await env.repo.syncVersion()
    const found = await messaging.searchChatUsers(env.ctx, "usr_a", "  민수 ")
    assert.deepEqual(found.items.map((u) => u.userId), ["usr_b"])
    assert.deepEqual(Object.keys(found.items[0]).sort(), ["avatarUrl", "bio", "displayName", "userId"])
    assert.equal((await messaging.searchChatUsers(env.ctx, "usr_a", "runner")).items[0]?.userId, "usr_b")
    assert.deepEqual((await messaging.searchChatUsers(env.ctx, "usr_b", "민수")).items, [])
    assert.deepEqual((await messaging.searchChatUsers(env.ctx, "usr_a", "")).items, [])
    assert.deepEqual((await messaging.searchChatUsers(env.ctx, "usr_a", "%")).items, [])
    assert.equal(await env.repo.syncVersion(), before, "검색은 DB에 기록하거나 동기화 버전을 올리지 않음")
    const room = await messaging.startChat(env.ctx, "usr_a", found.items[0].userId)
    assert.equal(room.otherUser.displayName, "민수 Runner")
    await updateMyProfile(env.ctx, "usr_b", { displayName: "달리는사람" })
    const profile = await userProfile(env.ctx, "usr_a", "usr_b")
    assert.deepEqual((await messaging.searchChatUsers(env.ctx, "usr_a", "Runner")).items, [])
    assert.equal((await messaging.searchChatUsers(env.ctx, "usr_a", "달리는")).items[0]?.displayName, profile.user.displayName)
  } finally { await env.repo.close() }
})

test("닉네임 검색은 20명까지, 긴 검색어는 거절한다", async () => {
  const env = await makeEnv()
  try {
    await env.repo.tx(async (s) => {
      const base = (await s.get("users", { userId: "usr_b" }))!
      for (let i = 0; i < 25; i++) await s.insert("users", { ...base, userId: `usr_match_${i}`, displayName: `검색${String(i).padStart(2, "0")}` })
    })
    const result = await messaging.searchChatUsers(env.ctx, "usr_a", "검색")
    assert.equal(result.items.length, 20)
    assert.equal(result.items[0].displayName, "검색00")
    await assert.rejects(messaging.searchChatUsers(env.ctx, "usr_a", "가".repeat(21)), (e) => e instanceof OwndError && e.code === "VALIDATION_FAILED")
  } finally { await env.repo.close() }
})

test("닉네임 검색 API는 로그인 필수이며 공개 사용자 전체 목록을 노출하지 않는다", () => {
  assert.equal(classifyRoute("GET", "/api/users/search", {}), "AUTH")
  assert.equal(classifyRoute("POST", "/api/users/search", {}), "BLOCKED")
  const result = preparePublicRequest({ version: "2.0", rawPath: "/api/users/search", rawQueryString: "q=test", requestContext: { http: { method: "GET" } } }, { OWND_AUTH: "firebase", FIREBASE_PROJECT_ID: "test" })
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.result.statusCode, 401)
})

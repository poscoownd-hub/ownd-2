import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import * as messaging from "../src/services/messaging.ts"
import { makeEnv } from "./helpers.ts"

const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code

test("a user can start one direct chat with another user and send/read text messages", async () => {
  const env = await makeEnv()
  const first = await messaging.startChat(env.ctx, "usr_a", "usr_b")
  const same = await messaging.startChat(env.ctx, "usr_b", "usr_a")
  assert.equal(first.chatId, same.chatId)
  const sent = await messaging.sendMessage(env.ctx, "usr_a", first.chatId, "안녕하세요")
  assert.equal(sent.mine, true)
  assert.equal((await messaging.listMessages(env.ctx, "usr_b", first.chatId)).items[0]?.body, "안녕하세요")
  assert.equal((await messaging.listChats(env.ctx, "usr_b")).items[0]?.lastMessage, "안녕하세요")
})

test("direct chat rejects self chats and access by nonparticipants", async () => {
  const env = await makeEnv()
  await assert.rejects(messaging.startChat(env.ctx, "usr_a", "usr_a"), isCode("VALIDATION_FAILED"))
  const room = await messaging.startChat(env.ctx, "usr_a", "usr_b")
  await assert.rejects(messaging.listMessages(env.ctx, "usr_c", room.chatId), isCode("FORBIDDEN"))
  await assert.rejects(messaging.sendMessage(env.ctx, "usr_c", room.chatId, "몰래"), isCode("FORBIDDEN"))
})

test("unread: the other side's new message is unread until read, my own messages never are, and reading does not bump sync", async () => {
  const env = await makeEnv()
  const room = await messaging.startChat(env.ctx, "usr_a", "usr_b")
  assert.equal(room.unread, false)
  assert.equal((await messaging.listChats(env.ctx, "usr_a")).items.length, 0, "메시지 없는 방은 목록에 없음")
  await messaging.sendMessage(env.ctx, "usr_a", room.chatId, "안녕")
  assert.equal((await messaging.listChats(env.ctx, "usr_a")).items[0]?.unread, false)
  assert.equal((await messaging.listChats(env.ctx, "usr_b")).items[0]?.unread, true)
  const before = await env.repo.syncVersion()
  await messaging.markChatRead(env.ctx, "usr_b", room.chatId)
  assert.equal(await env.repo.syncVersion(), before, "읽음 처리는 동기화 버전을 올리지 않음")
  assert.equal((await messaging.listChats(env.ctx, "usr_b")).items[0]?.unread, false)
  env.ctx.clock.offsetMs += 1000
  await messaging.sendMessage(env.ctx, "usr_b", room.chatId, "반가워요")
  assert.equal((await messaging.listChats(env.ctx, "usr_a")).items[0]?.unread, true)
  assert.equal((await messaging.listChats(env.ctx, "usr_b")).items[0]?.unread, false)
  await assert.rejects(messaging.markChatRead(env.ctx, "usr_c", room.chatId), isCode("FORBIDDEN"))
  await assert.rejects(messaging.startChat(env.ctx, "usr_a", undefined), isCode("VALIDATION_FAILED"))
})

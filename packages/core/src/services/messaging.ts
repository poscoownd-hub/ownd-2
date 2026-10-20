// 1:1 텍스트 채팅(v11). 사용자 = 로그인한 OWND 사용자(Firebase Google 계정에 연결된 userId).
// 새 메시지는 쓰기 트랜잭션이 올리는 동기화 버전(/api/sync/version, 3초 폴링)으로 열린 화면에 반영된다(별도 실시간 연결 없음).
// 읽음 표시는 chat_reads에 "마지막으로 읽은 시각"만 둔다(상대에게 보이는 읽음 확인은 없음).
// 한 트랜잭션의 조회는 차례로 한다(PostgreSQL 연결 하나에 동시 질의를 걸지 않게).
import type { ChatMessageView, ChatRoom, ChatSummary, PublicUser } from "../contract/social.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import type { Store } from "../ports/repository.ts"
import { type Ctx, nowIso } from "./context.ts"

const MESSAGE_MAX = 2000
const MESSAGE_PAGE_SIZE = 100

async function publicUser(ctx: Ctx, store: Store, userId: string): Promise<PublicUser> {
  const user = await store.get("users", { userId })
  if (!user || user.status !== "ACTIVE") throw new OwndError("NOT_FOUND", "사용자를 찾을 수 없어요.", { userId })
  const profile = await store.get("userProfiles", { userId })
  return { userId, displayName: user.displayName, avatarUrl: profile?.avatarRef ? ctx.storage.publicUrl(profile.avatarRef) : null, bio: profile?.bio ?? "" }
}

/** 한 요청 안에서 같은 사용자를 여러 번 읽지 않게(채팅방 메시지는 보낸 사람이 2명뿐) */
function userCache(ctx: Ctx, store: Store): (userId: string) => Promise<PublicUser> {
  const cache = new Map<string, Promise<PublicUser>>()
  return (userId) => {
    let hit = cache.get(userId)
    if (!hit) cache.set(userId, (hit = publicUser(ctx, store, userId)))
    return hit
  }
}

async function participantRoom(store: Store, userId: string, chatId: string): Promise<ChatRoom> {
  const room = await store.get("chatRooms", { chatId })
  if (!room) throw new OwndError("NOT_FOUND", "채팅방을 찾을 수 없어요.", { chatId })
  if (room.participantA !== userId && room.participantB !== userId) throw new OwndError("FORBIDDEN", "참여 중인 채팅방만 볼 수 있어요.")
  return room
}

/** 읽은 시각을 앞으로만 옮긴다(늦게 도착한 요청이 되돌리지 않게) */
async function advanceRead(store: Store, chatId: string, userId: string, at: string): Promise<void> {
  const read = await store.get("chatReads", { chatId, userId })
  if (!read) await store.insert("chatReads", { chatId, userId, lastReadAt: at })
  else if (read.lastReadAt < at) await store.update("chatReads", { chatId, userId }, { lastReadAt: at })
}

async function summary(store: Store, userOf: (userId: string) => Promise<PublicUser>, room: ChatRoom, userId: string): Promise<ChatSummary> {
  const otherUser = await userOf(room.participantA === userId ? room.participantB : room.participantA)
  const read = await store.get("chatReads", { chatId: room.chatId, userId })
  // 내가 보내면 내 읽은 시각도 그 시각으로 옮기므로, 마지막 메시지가 읽은 시각보다 뒤면 상대가 보낸 새 메시지다
  const unread = room.lastMessage !== "" && (!read || read.lastReadAt < room.lastMessageAt)
  return { ...room, otherUser, unread }
}

/** 닉네임 부분 일치 검색. 본인·비활성 계정 제외, 공개 프로필만 최대 20명 반환(검색 기록 저장 안 함). */
export async function searchChatUsers(ctx: Ctx, userId: string, query: string): Promise<{ items: PublicUser[] }> {
  const term = query.trim().normalize("NFC").toLowerCase()
  if (term.length > 20) throw new OwndError("VALIDATION_FAILED", "닉네임 검색어는 20자 이하로 입력해주세요.")
  if (!term) return { items: [] }
  return ctx.repo.read(async (store) => {
    const users = await store.find("users", { status: "ACTIVE", userId: { ne: userId } }, { orderBy: [["displayName", "asc"], ["userId", "asc"]] })
    const matches = users.filter((u) => u.displayName.normalize("NFC").toLowerCase().includes(term)).slice(0, 20)
    const items: PublicUser[] = []
    for (const user of matches) items.push(await publicUser(ctx, store, user.userId))
    return { items }
  })
}

export async function startChat(ctx: Ctx, userId: string, otherUserId: unknown): Promise<ChatSummary> {
  if (typeof otherUserId !== "string" || !otherUserId) throw new OwndError("VALIDATION_FAILED", "채팅할 상대를 선택해주세요.", { field: "userId" })
  if (userId === otherUserId) throw new OwndError("VALIDATION_FAILED", "자기 자신과는 채팅할 수 없어요.")
  const [participantA, participantB] = [userId, otherUserId].sort()
  const createdAt = nowIso(ctx)
  await ctx.repo.tx(async (store) => {
    await publicUser(ctx, store, userId)
    await publicUser(ctx, store, otherUserId)
    const existing = await store.get("chatRooms", { participantA, participantB })
    if (!existing) {
      await store.insertIgnore("chatRooms", {
        chatId: newId("chat"), participantA, participantB, lastMessage: "", lastMessageAt: createdAt, createdAt,
      })
    }
  })
  return ctx.repo.read(async (store) => {
    const room = await store.get("chatRooms", { participantA, participantB })
    if (!room) throw new OwndError("INTERNAL", "채팅방을 만들지 못했어요.")
    return summary(store, userCache(ctx, store), room, userId)
  })
}

export async function listChats(ctx: Ctx, userId: string): Promise<{ items: ChatSummary[] }> {
  return ctx.repo.read(async (store) => {
    const asA = await store.find("chatRooms", { participantA: userId })
    const asB = await store.find("chatRooms", { participantB: userId })
    // 메시지가 한 번도 없는 방(채팅 시작만 누른 방)은 목록에 띄우지 않는다
    const rooms = [...asA, ...asB].filter((room) => room.lastMessage !== "").sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
    const userOf = userCache(ctx, store)
    const items: ChatSummary[] = []
    for (const room of rooms) items.push(await summary(store, userOf, room, userId))
    return { items }
  })
}

export async function listMessages(ctx: Ctx, userId: string, chatId: string): Promise<{ items: ChatMessageView[] }> {
  return ctx.repo.read(async (store) => {
    await participantRoom(store, userId, chatId)
    const rows = await store.find("chatMessages", { chatId }, { orderBy: [["createdAt", "desc"]], limit: MESSAGE_PAGE_SIZE })
    rows.reverse()
    const userOf = userCache(ctx, store)
    const items: ChatMessageView[] = []
    for (const message of rows) items.push({ ...message, sender: await userOf(message.senderId), mine: message.senderId === userId })
    return { items }
  })
}

export async function sendMessage(ctx: Ctx, userId: string, chatId: string, body: unknown): Promise<ChatMessageView> {
  if (typeof body !== "string" || !body.trim() || body.trim().length > MESSAGE_MAX)
    throw new OwndError("VALIDATION_FAILED", `메시지는 1~${MESSAGE_MAX}자로 입력해주세요.`, { field: "body" })
  const createdAt = nowIso(ctx)
  const message = { messageId: newId("chatMessage"), chatId, senderId: userId, body: body.trim(), createdAt }
  return ctx.repo.tx(async (store) => {
    await participantRoom(store, userId, chatId)
    const sender = await publicUser(ctx, store, userId)
    await store.insert("chatMessages", message)
    await store.update("chatRooms", { chatId }, { lastMessage: message.body, lastMessageAt: createdAt })
    await advanceRead(store, chatId, userId, createdAt)
    return { ...message, sender, mine: true }
  })
}

/**
 * 지금 채팅방의 마지막 메시지까지 읽음 처리. 읽음 표시는 본인 화면에만 쓰이므로 동기화 버전을 올리지 않는다
 * (올리면 열린 모든 화면이 다시 조회해 읽음 처리 → 재조회가 반복될 수 있음).
 */
export async function markChatRead(ctx: Ctx, userId: string, chatId: string): Promise<{ ok: true }> {
  await ctx.repo.tx(async (store) => {
    const room = await participantRoom(store, userId, chatId)
    if (room.lastMessage !== "") await advanceRead(store, chatId, userId, room.lastMessageAt)
  }, { derived: true })
  return { ok: true }
}

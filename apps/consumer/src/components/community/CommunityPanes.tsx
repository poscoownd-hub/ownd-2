// 커뮤니티 안의 세 화면(피드·채팅·게시판) 본문. 각 본문이 자기 스크롤을 가진다(상단 버튼은 고정).
import { useCallback, useRef, useState } from "react"
import { Image, Pressable, RefreshControl, ScrollView, View } from "react-native"
import { router, useFocusEffect } from "expo-router"
import type { ChatSummary, CommunityCategory, CommunityPostView } from "@ownd/core/contract"
import { PenLine } from "lucide-react-native"
import { Button, Divider, EmptyState, ErrorState, ListRow, LoadingState, PAGE_PADDING, Txt, ViewTabs, color, radius, space } from "@ownd/ui"
import { FeedList } from "../FeedList"
import { api, errorMessage, isUnreachable, media } from "../../lib/api"
import { COMMUNITY_CATEGORIES, categoryLabel } from "./categories"
import { ReactionSummary } from "./Reactions"
import { ChatUserSearch } from "./ChatUserSearch"
import { useApi } from "../../lib/useApi"
import { useSession } from "../../lib/session"

const scrollStyle = { paddingHorizontal: PAGE_PADDING, paddingTop: space.md, paddingBottom: space.xxxl * 2 }

// ── 피드: [추천 · 팔로잉] → 공개된 이용 후기(예약 방문 인증은 서버 사실). 추천 기준(D22): 내 활동 지역 또는 관심 종목, 최신순 ──
export function FeedPane() {
  const [tab, setTab] = useState<"recommended" | "following">("recommended")
  return (
    <FeedList
      key={tab}
      load={(cursor) => api.feed(tab, cursor)}
      deps={[tab]}
      header={
        <View style={{ paddingTop: space.md }}>
          <ViewTabs
            value={tab}
            onChange={setTab}
            views={[
              { key: "recommended", label: "추천" },
              { key: "following", label: "팔로잉" },
            ]}
          />
          <Txt variant="caption" tone="tertiary">
            {tab === "recommended" ? "내 활동 지역·관심 종목과 맞는 이용 후기 · 최신순" : "팔로우한 사람의 이용 후기 · 최신순"}
          </Txt>
        </View>
      }
      empty={
        tab === "recommended"
          ? { title: "아직 추천할 후기가 없어요", description: "MY에서 활동 지역·관심 종목을 정하면 맞는 후기를 보여드려요." }
          : { title: "팔로우한 사람의 후기가 없어요", description: "추천 피드에서 마음에 드는 사람을 팔로우해보세요." }
      }
    />
  )
}

// ── 채팅: 내 1:1 채팅 목록(최근 메시지 순). 상대가 보낸 안 읽은 메시지가 있으면 점 ──
/** 채팅 목록 조회(커뮤니티 화면이 한 번 불러 상단 버튼의 안 읽음 점과 채팅 목록에 같이 쓴다) */
export function useMyChats() {
  const session = useSession()
  return useApi<{ items: ChatSummary[] }>(session ? () => api.myChats() : null, ["my-chats", session?.user.userId])
}

export function ChatPane({ list }: { list: ReturnType<typeof useMyChats> }) {
  // 채팅방에서 돌아오면 읽음 표시를 다시 받아온다(읽음 처리는 동기화 버전을 올리지 않음)
  const firstFocus = useRef(true)
  const reload = list.reload
  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) firstFocus.current = false
      else reload()
    }, [reload]),
  )
  return (
    <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" contentContainerStyle={scrollStyle} refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} />}>
      <ChatUserSearch />
      {list.loading ? (
        <LoadingState />
      ) : list.error ? (
        <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} />
      ) : list.data?.items.length ? (
        list.data.items.map((chat) => (
          <ListRow
            key={chat.chatId}
            title={chat.otherUser.displayName}
            subtitle={chat.lastMessage}
            meta={new Date(chat.lastMessageAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            right={chat.unread ? <View accessibilityLabel="안 읽은 메시지" style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color.text }} /> : undefined}
            chevron
            onPress={() => router.push({ pathname: "/chat/[chatId]", params: { chatId: chat.chatId, name: chat.otherUser.displayName } })}
          />
        ))
      ) : (
        <EmptyState title="아직 채팅이 없어요" description="위에서 닉네임을 검색하거나 게시판 작성자에게 대화를 시작해보세요." />
      )}
    </ScrollView>
  )
}

// ── 게시판: [전체·자유·운동메이트·질문·정보공유] → 글 목록(20개씩 더 보기). 글 작성은 우측 하단 둥근 버튼 ──
const categories: { key: "ALL" | CommunityCategory; label: string }[] = [{ key: "ALL", label: "전체" }, ...COMMUNITY_CATEGORIES]
const THUMB = 72

/** 첫 쪽부터 pages쪽까지(쪽당 20개) 이어 받는다. 다시 조회할 때도 불러온 만큼 유지된다 */
async function loadPages(category: CommunityCategory | undefined, pages: number): Promise<{ items: CommunityPostView[]; nextCursor: string | null }> {
  const items: CommunityPostView[] = []
  let cursor: string | null = null
  for (let page = 0; page < pages; page++) {
    const res = await api.communityPosts(category, cursor)
    items.push(...res.items)
    cursor = res.nextCursor
    if (!cursor) break
  }
  return { items, nextCursor: cursor }
}

export function BoardPane() {
  const session = useSession()
  const [category, setCategory] = useState<"ALL" | CommunityCategory>("ALL")
  const [pages, setPages] = useState(1)
  const list = useApi(session ? () => loadPages(category === "ALL" ? undefined : category, pages) : null, ["community-posts", session?.user.userId, category, pages])
  return (
    <View style={{ flex: 1 }}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ ...scrollStyle, paddingBottom: 120 }} refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} />}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginBottom: space.sm }}>
          {categories.map((item) => {
            const on = category === item.key
            return (
              <Pressable key={item.key} onPress={() => { setCategory(item.key); setPages(1) }} accessibilityRole="tab" accessibilityState={{ selected: on }} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, backgroundColor: on ? color.text : color.bgSubtle }}>
                <Txt variant="caption" style={{ color: on ? color.bg : color.text, fontWeight: on ? "700" : "500" }}>{item.label}</Txt>
              </Pressable>
            )
          })}
        </View>
        {list.loading ? <LoadingState /> : list.error ? (
          <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} />
        ) : list.data?.items.length ? (
          list.data.items.map((post, index) => {
            // 이전 응답 형식은 사진·반응 필드가 없을 수 있다.
            const photoUrls = Array.isArray(post.photoUrls) ? post.photoUrls : []
            const reactions = Array.isArray(post.reactions) ? post.reactions : []
            const cover = photoUrls[0]
            return (
              <View key={post.postId}>
                {index ? <Divider /> : null}
                <Pressable
                  onPress={() => router.push({ pathname: "/community/post/[postId]", params: { postId: post.postId } })}
                  accessibilityRole="button"
                  style={({ pressed }) => ({ paddingVertical: space.md, flexDirection: "row", gap: space.md, opacity: pressed ? 0.7 : 1 })}
                >
                  <View style={{ flex: 1, gap: 4 }}>
                    <Txt variant="caption" tone="tertiary">{categoryLabel(post.category)} · {post.author.displayName} · {new Date(post.createdAt).toLocaleDateString("ko-KR")}</Txt>
                    <Txt variant="bodyStrong" numberOfLines={1}>{post.title}</Txt>
                    <Txt variant="small" tone="secondary" numberOfLines={2}>{post.body}</Txt>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 10, marginTop: 2 }}>
                      <ReactionSummary reactions={reactions} />
                      <Txt variant="caption" tone="tertiary">💬 {post.commentCount}</Txt>
                    </View>
                  </View>
                  {cover ? (
                    <View style={{ width: THUMB, height: THUMB }}>
                      <Image source={{ uri: media(cover) ?? cover }} resizeMode="cover" style={{ width: THUMB, height: THUMB, borderRadius: radius.block, backgroundColor: color.bgSubtle }} />
                      {photoUrls.length > 1 ? (
                        <View style={{ position: "absolute", right: 4, bottom: 4, paddingHorizontal: 5, borderRadius: 8, backgroundColor: "rgba(0,0,0,0.6)" }}>
                          <Txt variant="caption" style={{ color: "#FFFFFF", fontSize: 10 }}>+{photoUrls.length - 1}</Txt>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </Pressable>
              </View>
            )
          })
        ) : (
          <EmptyState title="아직 게시글이 없어요" description="오른쪽 아래 버튼으로 첫 글을 써보세요." />
        )}
        {list.data?.nextCursor ? <Button kind="secondary" label="더 보기" onPress={() => setPages((n) => n + 1)} style={{ marginTop: space.md }} /> : null}
      </ScrollView>
      {/* 글 작성: 우측 하단 고정 둥근 버튼 */}
      <Pressable
        onPress={() => router.push("/community/create")}
        accessibilityRole="button"
        accessibilityLabel="글 작성"
        style={({ pressed }) => ({
          position: "absolute",
          right: PAGE_PADDING,
          bottom: space.lg,
          height: 52,
          paddingHorizontal: 20,
          borderRadius: 26,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          backgroundColor: color.text,
          opacity: pressed ? 0.85 : 1,
          shadowColor: "#000000",
          shadowOpacity: 0.18,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 4 },
          elevation: 6,
        })}
      >
        <PenLine size={18} color="#FFFFFF" />
        <Txt variant="small" style={{ color: "#FFFFFF", fontWeight: "700" }}>글 작성</Txt>
      </Pressable>
    </View>
  )
}

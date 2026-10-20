// MY → 내 게시글 목록과 관리(상세 보기·수정·삭제)
import { useCallback, useRef, useState } from "react"
import { FlatList, Image, Pressable, RefreshControl, View } from "react-native"
import { router, useFocusEffect } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import type { CommunityPostView } from "@ownd/core/contract"
import { Button, Divider, ErrorState, LoadingState, PAGE_PADDING, PageHeader, Screen, TopBar, Txt, color, radius, space, useToast } from "@ownd/ui"
import { categoryLabel } from "../components/community/categories"
import { api, errorMessage, isUnreachable, media } from "../lib/api"
import { useSession } from "../lib/session"
import { useApi } from "../lib/useApi"

const THUMB = 64

async function loadPages(pages: number): Promise<{ items: CommunityPostView[]; nextCursor: string | null }> {
  const items: CommunityPostView[] = []
  let cursor: string | null = null
  for (let page = 0; page < pages; page++) {
    const res = await api.myCommunityPosts(cursor)
    items.push(...res.items)
    cursor = res.nextCursor
    if (!cursor) break
  }
  return { items, nextCursor: cursor }
}

export default function MyPosts() {
  const session = useSession()
  const toast = useToast()
  const [pages, setPages] = useState(1)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const list = useApi(session ? () => loadPages(pages) : null, ["my-community-posts", session?.user.userId, pages])
  const firstFocus = useRef(true)
  const reload = list.reload

  useFocusEffect(
    useCallback(() => {
      if (firstFocus.current) firstFocus.current = false
      else reload()
    }, [reload]),
  )

  const remove = async (postId: string) => {
    setBusyId(postId)
    try {
      await api.deleteCommunityPost(postId)
      setConfirmId(null)
      toast("게시글을 삭제했어요")
      await list.refresh()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Screen
      scroll={false}
      contentStyle={{ paddingHorizontal: 0 }}
      header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))} backIcon={ChevronLeft} title="내 게시글" />}
    >
      <FlatList
        data={list.data?.items ?? []}
        keyExtractor={(post) => post.postId}
        ItemSeparatorComponent={() => <Divider />}
        renderItem={({ item }) => {
          const photos = Array.isArray(item.photoUrls) ? item.photoUrls : []
          const cover = photos[0]
          return (
            <View>
              <Pressable
                onPress={() => router.push({ pathname: "/community/post/[postId]", params: { postId: item.postId } })}
                accessibilityRole="button"
                accessibilityLabel={`게시글 보기: ${item.title}`}
                style={({ pressed }) => ({ flexDirection: "row", gap: space.md, paddingVertical: space.md, opacity: pressed ? 0.7 : 1 })}
              >
                <View style={{ flex: 1, gap: 4 }}>
                  <Txt variant="caption" tone="tertiary">{categoryLabel(item.category)} · {new Date(item.createdAt).toLocaleDateString("ko-KR")}</Txt>
                  <Txt variant="bodyStrong" numberOfLines={1}>{item.title}</Txt>
                  <Txt variant="small" tone="secondary" numberOfLines={2}>{item.body}</Txt>
                  <Txt variant="caption" tone="tertiary">댓글 {item.commentCount}개 · 눌러서 게시글 보기</Txt>
                </View>
                {cover ? <Image source={{ uri: media(cover) ?? cover }} resizeMode="cover" accessibilityLabel="게시글 첨부 사진" style={{ width: THUMB, height: THUMB, borderRadius: radius.block, backgroundColor: color.bgSubtle }} /> : null}
              </Pressable>
              <View style={{ flexDirection: "row", gap: space.xs, marginBottom: confirmId === item.postId ? space.xs : space.md }}>
                <Button size="sm" kind="secondary" label="수정" disabled={!!busyId} onPress={() => router.push({ pathname: "/community/create", params: { postId: item.postId } })} />
                {confirmId !== item.postId ? <Button size="sm" kind="danger" label="삭제" disabled={!!busyId} onPress={() => setConfirmId(item.postId)} /> : null}
              </View>
              {confirmId === item.postId ? (
                <View style={{ marginBottom: space.md }}>
                  <Txt variant="caption" tone="secondary">이 게시글을 삭제할까요? 삭제하면 복구할 수 없어요.</Txt>
                  <View style={{ flexDirection: "row", gap: space.xs, marginTop: space.xs }}>
                    <Button size="sm" kind="secondary" label="취소" disabled={busyId === item.postId} onPress={() => setConfirmId(null)} />
                    <Button size="sm" kind="danger" label="삭제 확인" busy={busyId === item.postId} disabled={!!busyId} onPress={() => void remove(item.postId)} />
                  </View>
                </View>
              ) : null}
            </View>
          )
        }}
        ListHeaderComponent={
          <View style={{ paddingTop: space.lg }}>
            <PageHeader title="내 게시글" description="내가 커뮤니티에 작성한 글을 확인하고 관리할 수 있어요." />
            {list.loading ? <LoadingState /> : null}
            {list.error ? <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} /> : null}
            {list.data && list.data.items.length === 0 ? <View style={{ alignItems: "center", paddingVertical: space.xxxl, gap: space.xs }}><Txt variant="smallStrong">작성한 게시글이 없어요</Txt><Txt variant="caption" tone="tertiary">커뮤니티 게시판에서 첫 글을 작성해보세요.</Txt></View> : null}
          </View>
        }
        ListFooterComponent={list.data?.nextCursor ? <Button full kind="secondary" label="더 보기" onPress={() => setPages((count) => count + 1)} style={{ marginTop: space.md }} /> : null}
        contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingBottom: space.xxxl * 2, flexGrow: 1 }}
        refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} />}
      />
    </Screen>
  )
}

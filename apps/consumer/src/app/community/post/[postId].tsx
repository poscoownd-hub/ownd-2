// 게시글 상세: 분류·제목·작성자(머리) → 사진(가로로 넘김) → 내용 → 이모지 반응 → 채팅/삭제 → 댓글
import { useState } from "react"
import { Image, Pressable, ScrollView, TextInput, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, Divider, EmptyState, ErrorState, LoadingState, Screen, Section, TopBar, Txt, color, radius, useToast, space } from "@ownd/ui"
import { param } from "../../../components/nav"
import { categoryLabel } from "../../../components/community/categories"
import { ReactionBar } from "../../../components/community/Reactions"
import { api, errorMessage, isUnreachable, media } from "../../../lib/api"
import { useSession } from "../../../lib/session"
import { useApi } from "../../../lib/useApi"

/** 첨부 사진: 화면 폭에 맞춰 한 장씩 가로로 넘긴다(4:3, 잘리지 않게 contain) */
function PhotoPager({ urls }: { urls: string[] }) {
  const [width, setWidth] = useState(0)
  const [page, setPage] = useState(0)
  if (!urls.length) return null
  const height = Math.round((width * 3) / 4)
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ marginBottom: space.lg }}>
      {width > 0 ? (
        <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} onMomentumScrollEnd={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))} onScroll={(e) => setPage(Math.round(e.nativeEvent.contentOffset.x / width))} scrollEventThrottle={64} style={{ borderRadius: radius.block, overflow: "hidden" }}>
          {urls.map((u, i) => (
            <Image key={u} source={{ uri: media(u) ?? u }} resizeMode="contain" accessibilityLabel={`첨부 사진 ${i + 1}/${urls.length}`} style={{ width, height, backgroundColor: color.bgSubtle }} />
          ))}
        </ScrollView>
      ) : null}
      {urls.length > 1 ? <Txt variant="caption" tone="tertiary" align="center" style={{ marginTop: space.xs }}>{page + 1} / {urls.length} · 옆으로 넘겨 보기</Txt> : null}
    </View>
  )
}

export default function CommunityPost() {
  const params = useLocalSearchParams<{ postId: string }>()
  const postId = param(params.postId) ?? ""
  const session = useSession()
  const toast = useToast()
  const post = useApi(session && postId ? () => api.communityPost(postId) : null, ["community-post", postId, session?.user.userId])
  const comments = useApi(session && postId ? () => api.communityPostComments(postId) : null, ["community-post-comments", postId, session?.user.userId])
  const [comment, setComment] = useState("")
  const [busy, setBusy] = useState(false)
  /** 삭제 확인 중인 대상: 게시글("post") 또는 댓글 ID */
  const [confirming, setConfirming] = useState<string | null>(null)
  const item = post.data
  const goBack = () => (router.canGoBack() ? router.back() : router.replace({ pathname: "/community", params: { view: "board" } }))
  const sendComment = async () => {
    if (!comment.trim()) return
    setBusy(true)
    try {
      await api.addCommunityPostComment(postId, comment.trim())
      setComment("")
      await Promise.all([comments.reload(), post.reload()])
    } catch (e) { toast(errorMessage(e)) } finally { setBusy(false) }
  }
  const startChat = async () => {
    if (!item) return
    try {
      const room = await api.startChat(item.author.userId)
      router.push({ pathname: "/chat/[chatId]", params: { chatId: room.chatId, name: item.author.displayName } })
    } catch (e) { toast(errorMessage(e)) }
  }
  const removePost = async () => {
    setBusy(true)
    try {
      await api.deleteCommunityPost(postId)
      toast("게시글을 삭제했어요")
      goBack()
    } catch (e) { toast(errorMessage(e)) } finally { setBusy(false); setConfirming(null) }
  }
  const removeComment = async (commentId: string) => {
    setBusy(true)
    try {
      await api.deleteCommunityPostComment(postId, commentId)
      comments.reload()
      post.reload()
    } catch (e) { toast(errorMessage(e)) } finally { setBusy(false); setConfirming(null) }
  }
  const confirmRow = (label: string, onConfirm: () => void) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: space.xs }}>
      <Txt variant="caption" tone="secondary" style={{ flex: 1 }}>{label}</Txt>
      <Button kind="secondary" label="취소" disabled={busy} onPress={() => setConfirming(null)} />
      <Button kind="danger" label="삭제" busy={busy} disabled={busy} onPress={onConfirm} />
    </View>
  )
  return (
    <Screen header={<TopBar onBack={goBack} backIcon={ChevronLeft} title="커뮤니티" />} onRefresh={() => (post.refresh(), comments.refresh())} refreshing={post.refreshing}>
      {!session ? <EmptyState title="로그인 후 게시글을 볼 수 있어요" description="로그인하고 다시 시도해주세요." /> : post.loading ? <LoadingState /> : post.error || !item ? (
        <ErrorState offline={isUnreachable(post.error)} message={errorMessage(post.error)} onRetry={post.reload} />
      ) : (
        <>
          {/* 머리: 분류 → 제목 → 작성자·시각 (내용과 선으로 구분) */}
          <View style={{ alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: color.bgSubtle, marginBottom: space.sm }}>
            <Txt variant="caption" style={{ fontWeight: "700" }}>{categoryLabel(item.category)}</Txt>
          </View>
          <Txt accessibilityRole="header" style={{ fontSize: 22, lineHeight: 30, fontWeight: "800" }}>{item.title}</Txt>
          <Txt variant="caption" tone="secondary" style={{ marginTop: space.xs }}>{item.author.displayName} · {new Date(item.createdAt).toLocaleString("ko-KR")}</Txt>
          <Divider style={{ marginVertical: space.md }} />
          <PhotoPager urls={item.photoUrls} />
          <Txt variant="body" style={{ lineHeight: 25, marginBottom: space.lg }}>{item.body}</Txt>
          <View style={{ marginBottom: space.md }}>
            <ReactionBar postId={postId} reactions={item.reactions} />
          </View>
          <View style={{ flexDirection: "row", gap: space.sm, marginBottom: confirming === "post" ? space.sm : space.lg }}>
            {item.author.userId !== session.user.userId ? <Button kind="secondary" label="작성자에게 채팅" onPress={() => void startChat()} /> : <Button kind="ghost" label="글 삭제" disabled={busy} onPress={() => setConfirming("post")} />}
          </View>
          {confirming === "post" ? <View style={{ marginBottom: space.lg }}>{confirmRow("이 게시글을 삭제할까요?", () => void removePost())}</View> : null}
          <Section title={`댓글 ${item.commentCount}개`}>
            {comments.loading ? <LoadingState /> : comments.error ? <ErrorState message={errorMessage(comments.error)} onRetry={comments.reload} /> : comments.data?.items.length ? comments.data.items.map((entry, index) => (
              <View key={entry.commentId}>
                {index ? <Divider /> : null}
                <View style={{ paddingVertical: space.sm }}>
                  <View style={{ flexDirection: "row", alignItems: "center" }}>
                    <Txt variant="caption" tone="secondary" style={{ flex: 1 }}>{entry.author.displayName} · {new Date(entry.createdAt).toLocaleString("ko-KR")}</Txt>
                    {entry.mine && confirming !== entry.commentId ? (
                      <Pressable onPress={() => setConfirming(entry.commentId)} hitSlop={8} accessibilityRole="button" accessibilityLabel="댓글 삭제">
                        <Txt variant="caption" tone="tertiary">삭제</Txt>
                      </Pressable>
                    ) : null}
                  </View>
                  <Txt variant="body" style={{ marginTop: space.xs }}>{entry.body}</Txt>
                  {confirming === entry.commentId ? confirmRow("이 댓글을 삭제할까요?", () => void removeComment(entry.commentId)) : null}
                </View>
              </View>
            )) : <Txt variant="caption" tone="tertiary">첫 댓글을 남겨보세요.</Txt>}
          </Section>
          <View style={{ flexDirection: "row", gap: space.sm, alignItems: "center", marginTop: space.md }}>
            <TextInput value={comment} onChangeText={setComment} placeholder="댓글 입력" maxLength={300} style={{ flex: 1, borderWidth: 1, borderColor: "#DDD", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, color: "#111" }} />
            <Pressable disabled={busy || !comment.trim()} onPress={() => void sendComment()} style={{ padding: 12, opacity: busy || !comment.trim() ? 0.45 : 1 }}><Txt variant="bodyStrong">등록</Txt></Pressable>
          </View>
        </>
      )}
    </Screen>
  )
}

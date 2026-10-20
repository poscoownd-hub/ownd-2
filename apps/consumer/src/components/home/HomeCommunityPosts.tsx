// 홈 "게시판 최신글": 추천 장소 상자 아래 가로 카드 줄(사진·제목·반응). 카드를 누르면 글 상세, 화살표는 커뮤니티 게시판.
// 모양은 바로 위 "근처 운동 장소 둘러보기" 상자와 맞춘다(흰 바탕·검은 2px 테두리). 홈은 스크롤이 없어 카드는 낮게(64) 둔다.
import { ActivityIndicator, Image, Pressable, ScrollView, View } from "react-native"
import { ArrowRight } from "lucide-react-native"
import { router } from "expo-router"
import { FontText as Text } from "@ownd/ui"
import { api, media } from "../../lib/api"
import { useSession } from "../../lib/session"
import { useApi } from "../../lib/useApi"
import { categoryLabel } from "../community/categories"

const INK = "#000000"
const SUB = "#666666"
const TILE = "#ECEAE5"
const CARD_W = 210
const CARD_H = 64
const THUMB = 48
const MAX_CARDS = 10

export function HomeCommunityPosts({ compact = false }: { compact?: boolean }) {
  const session = useSession()
  const posts = useApi(session ? () => api.communityPosts() : null, ["home-community-posts", session?.user.userId])
  const items = (posts.data?.items ?? []).slice(0, MAX_CARDS)
  const openBoard = () => router.push({ pathname: "/community", params: { view: "board" } })
  if (compact) {
    if (!items.length) return null
    return (
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: -10 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 12 }}>
        {items.slice(0, 5).map((post) => {
          const photoUrls = Array.isArray(post.photoUrls) ? post.photoUrls : []
          const cover = photoUrls[0] ? media(photoUrls[0]) : null
          return (
            <Pressable key={post.postId} onPress={() => router.push({ pathname: "/community/post/[postId]", params: { postId: post.postId } })} accessibilityRole="button" accessibilityLabel={post.title} style={({ pressed }) => ({ width: 76, opacity: pressed ? 0.82 : 1 })}>
              <View style={{ width: 76, height: 52, borderRadius: 10, backgroundColor: TILE, overflow: "hidden" }}>
                {cover ? <Image source={{ uri: cover }} resizeMode="cover" style={{ width: 76, height: 52 }} /> : null}
              </View>
              <Text numberOfLines={2} style={{ color: INK, fontSize: 10, lineHeight: 13, fontWeight: "700", marginTop: 4 }}>{post.title}</Text>
            </Pressable>
          )
        })}
      </ScrollView>
    )
  }
  return (
    <View style={{ width: "100%", backgroundColor: "#FFFFFF", borderRadius: 18, borderWidth: 2, borderColor: INK, paddingTop: 12, paddingBottom: 12, marginTop: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, marginBottom: 10 }}>
        <Text style={{ color: INK, fontSize: 15, fontWeight: "800" }}>게시판 최신글</Text>
        <Pressable onPress={openBoard} accessibilityRole="button" accessibilityLabel="커뮤니티 게시판으로" hitSlop={8} style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: "#F1F1F1", alignItems: "center", justifyContent: "center" }}>
          <ArrowRight size={16} color={INK} />
        </Pressable>
      </View>
      {posts.loading && !items.length ? (
        <View style={{ height: 60, alignItems: "center", justifyContent: "center" }}>
          <ActivityIndicator color={INK} accessibilityLabel="게시글 불러오는 중" />
        </View>
      ) : posts.error && !items.length ? (
        <Pressable onPress={posts.reload} accessibilityRole="button" style={{ marginHorizontal: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: "#F7F7F7" }}>
          <Text style={{ color: INK, fontSize: 12 }}>게시글을 불러오지 못했어요 · 다시 시도</Text>
        </Pressable>
      ) : !items.length ? (
        <Pressable onPress={() => router.push("/community/create")} accessibilityRole="button" style={{ marginHorizontal: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, backgroundColor: "#F7F7F7" }}>
          <Text style={{ color: INK, fontSize: 12 }}>아직 게시글이 없어요 · 첫 글 쓰기</Text>
        </Pressable>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingHorizontal: 12, paddingBottom: 3 }}>
          {items.map((post) => {
            // 이전 API 응답·기존 게시글에는 사진/반응 필드가 없을 수 있어 목록 경계에서 기본값 처리
            const photoUrls = Array.isArray(post.photoUrls) ? post.photoUrls : []
            const reactions = Array.isArray(post.reactions) ? post.reactions.slice(0, 3) : []
            const cover = photoUrls[0] ? media(photoUrls[0]) : null
            return (
              <Pressable
                key={post.postId}
                onPress={() => router.push({ pathname: "/community/post/[postId]", params: { postId: post.postId } })}
                accessibilityRole="button"
                accessibilityLabel={`${categoryLabel(post.category)} 게시글, ${post.title}`}
                style={({ pressed }) => ({ width: CARD_W, height: CARD_H, flexDirection: "row", alignItems: "center", gap: 10, padding: 8, borderRadius: 14, backgroundColor: "#F7F7F7", opacity: pressed ? 0.82 : 1 })}
              >
                <View style={{ width: THUMB, height: THUMB, borderRadius: 10, backgroundColor: TILE, overflow: "hidden", alignItems: "center", justifyContent: "center" }}>
                  {cover ? <Image source={{ uri: cover }} resizeMode="cover" style={{ width: THUMB, height: THUMB }} /> : <Text style={{ color: INK, fontSize: 10, fontWeight: "800" }}>{categoryLabel(post.category)}</Text>}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: INK, fontSize: 12, fontWeight: "800" }}>{post.title}</Text>
                  <Text numberOfLines={1} style={{ color: SUB, fontSize: 10, marginTop: 3 }}>
                    {reactions.length ? reactions.map((r) => `${r.emoji} ${r.count}`).join("  ") + "  " : ""}💬 {post.commentCount}
                  </Text>
                </View>
              </Pressable>
            )
          })}
        </ScrollView>
      )}
    </View>
  )
}

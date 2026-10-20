// 게시판 글쓰기: 분류 → 제목(한 줄) → 내용(여러 줄) → 사진(최대 10장). 제목과 내용은 칸을 나눠 따로 입력한다.
// 사진은 고르는 즉시 한 장씩 올리고(uploadCommunityPhoto), 글을 올릴 때 photoRefs 순서대로 붙인다.
import { useState } from "react"
import { Image, Pressable, TextInput, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft, ImagePlus, X } from "lucide-react-native"
import type { CommunityCategory, CommunityPostView } from "@ownd/core/contract"
import { Button, ErrorState, Icon, LoadingState, Screen, TopBar, Txt, color, radius, space, useToast } from "@ownd/ui"
import { COMMUNITY_CATEGORIES } from "../../components/community/categories"
import { param } from "../../components/nav"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { pickPhotos, uploadPicked, type PickedPhoto } from "../../lib/photoUpload"
import { useSession } from "../../lib/session"
import { useApi } from "../../lib/useApi"

const MAX_PHOTOS = 10
const TITLE_MAX = 80
const BODY_MAX = 2000
const THUMB = 76

function Label({ text, hint }: { text: string; hint?: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", marginBottom: space.xs }}>
      <Txt variant="small" style={{ fontWeight: "700" }}>{text}</Txt>
      {hint ? <Txt variant="caption" tone="tertiary">{hint}</Txt> : null}
    </View>
  )
}

const boxStyle = { borderWidth: 1, borderColor: color.borderStrong, borderRadius: radius.block, paddingHorizontal: 14, color: color.text, backgroundColor: color.bg } as const

function CommunityPostEditor({ initialPost }: { initialPost: CommunityPostView | null }) {
  const toast = useToast()
  const isEditing = !!initialPost
  const [category, setCategory] = useState<CommunityCategory>(initialPost?.category ?? "FREE")
  const [title, setTitle] = useState(initialPost?.title ?? "")
  const [body, setBody] = useState(initialPost?.body ?? "")
  const [photos, setPhotos] = useState<PickedPhoto[]>([])
  const [busy, setBusy] = useState(false)
  const uploading = photos.some((p) => p.uploading)
  const failed = photos.find((p) => p.error)
  const back = () => (router.canGoBack() ? router.back() : router.replace(isEditing ? "/my-posts" : { pathname: "/community", params: { view: "board" } }))

  const addPhotos = async () => {
    try {
      const assets = await pickPhotos(MAX_PHOTOS - photos.length, photos.map((p) => p.localUri))
      if (!assets.length) return
      setPhotos((ps) => [...ps, ...assets.map((a) => ({ localUri: a.uri, photoRef: null, uploading: true, error: null }))])
      for (const a of assets) {
        void uploadPicked(a, api.uploadCommunityPhoto).then((r) =>
          setPhotos((ps) => ps.map((p) => (p.localUri === a.uri ? { ...p, uploading: false, ...("photoRef" in r ? { photoRef: r.photoRef } : { error: r.error }) } : p))),
        )
      }
    } catch (e) {
      toast(errorMessage(e))
    }
  }

  const submit = async () => {
    if (!title.trim() || !body.trim()) return toast("제목과 내용을 입력해주세요.")
    setBusy(true)
    try {
      if (initialPost) {
        await api.updateCommunityPost(initialPost.postId, { category, title: title.trim(), body: body.trim() })
        toast("게시글을 수정했어요")
      } else {
        const photoRefs = photos.map((p) => p.photoRef).filter((r): r is string => !!r)
        await api.createCommunityPost({ category, title: title.trim(), body: body.trim(), photoRefs })
        toast("게시글을 올렸어요")
      }
      back()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen
      header={<TopBar onBack={back} backIcon={ChevronLeft} title={isEditing ? "게시글 수정" : "글쓰기"} />}
      footer={
        <View style={{ paddingHorizontal: space.lg, paddingTop: space.sm }}>
          <Button full label={uploading ? "사진 올리는 중…" : isEditing ? "수정 완료" : "게시글 올리기"} busy={busy} disabled={busy || uploading || !!failed || !title.trim() || !body.trim()} onPress={() => void submit()} />
        </View>
      }
    >
      <Label text="분류" />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs, marginBottom: space.lg }}>
        {COMMUNITY_CATEGORIES.map((item) => {
          const on = category === item.key
          return (
            <Pressable key={item.key} onPress={() => setCategory(item.key)} accessibilityRole="radio" accessibilityState={{ checked: on }} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, backgroundColor: on ? color.text : color.bgSubtle }}>
              <Txt variant="caption" style={{ color: on ? color.bg : color.text, fontWeight: on ? "700" : "500" }}>{item.label}</Txt>
            </Pressable>
          )
        })}
      </View>

      <Label text="제목" hint={`${title.length}/${TITLE_MAX}`} />
      <TextInput value={title} onChangeText={setTitle} placeholder="제목을 입력해주세요" placeholderTextColor={color.textTertiary} maxLength={TITLE_MAX} accessibilityLabel="제목" style={[boxStyle, { height: 48, fontSize: 17, fontWeight: "700", marginBottom: space.lg }]} />

      <Label text="내용" hint={`${body.length}/${BODY_MAX}`} />
      <TextInput value={body} onChangeText={setBody} placeholder="운동 이야기, 같이 할 사람 찾기, 궁금한 점을 자세히 적어주세요" placeholderTextColor={color.textTertiary} maxLength={BODY_MAX} multiline textAlignVertical="top" accessibilityLabel="내용" style={[boxStyle, { minHeight: 200, paddingVertical: 12, fontSize: 15, lineHeight: 22, marginBottom: space.lg }]} />

      {isEditing ? (
        <Txt variant="caption" tone="tertiary">게시글에 첨부한 사진은 수정 후에도 그대로 유지돼요.</Txt>
      ) : (
        <>
          <Label text="사진" hint={`${photos.length}/${MAX_PHOTOS} · 장당 2.5MB`} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.sm }}>
            {photos.map((ph) => (
              <View key={ph.localUri} style={{ width: THUMB, height: THUMB }}>
                <Image source={{ uri: ph.localUri }} style={{ width: THUMB, height: THUMB, borderRadius: radius.block, backgroundColor: color.bgSubtle, opacity: ph.uploading || ph.error ? 0.5 : 1 }} />
                <Pressable
                  accessibilityLabel="사진 빼기"
                  onPress={() => setPhotos((ps) => ps.filter((x) => x.localUri !== ph.localUri))}
                  hitSlop={10}
                  style={{ position: "absolute", top: 4, right: 4, width: 22, height: 22, borderRadius: radius.round, backgroundColor: color.bg, borderWidth: 1, borderColor: color.border, alignItems: "center", justifyContent: "center" }}
                >
                  <Icon as={X} size={12} tone="default" />
                </Pressable>
                {ph.uploading || ph.error ? (
                  <Txt variant="caption" tone={ph.error ? "danger" : "secondary"} style={{ position: "absolute", bottom: 4, left: 4 }}>
                    {ph.error ? "실패" : "올리는 중"}
                  </Txt>
                ) : null}
              </View>
            ))}
            {photos.length < MAX_PHOTOS ? (
              <Pressable
                onPress={() => void addPhotos()}
                accessibilityRole="button"
                accessibilityLabel="사진 추가"
                style={({ pressed }) => ({ width: THUMB, height: THUMB, borderRadius: radius.block, borderWidth: 1, borderStyle: "dashed", borderColor: color.borderStrong, alignItems: "center", justifyContent: "center", backgroundColor: pressed ? color.bgSubtle : color.bg })}
              >
                <Icon as={ImagePlus} size={20} tone="secondary" />
              </Pressable>
            ) : null}
          </View>
          {failed ? <Txt variant="caption" tone="danger" style={{ marginTop: space.xs }}>{failed.error} · 실패한 사진을 빼고 올려주세요.</Txt> : null}
        </>
      )}
    </Screen>
  )
}

export default function CommunityCreate() {
  const params = useLocalSearchParams<{ postId?: string | string[] }>()
  const postId = param(params.postId)
  const session = useSession()
  const post = useApi(session && postId ? () => api.communityPost(postId) : null, ["community-post-edit", postId, session?.user.userId])
  const back = () => (router.canGoBack() ? router.back() : router.replace(postId ? "/my-posts" : { pathname: "/community", params: { view: "board" } }))

  if (!postId) return <CommunityPostEditor initialPost={null} />
  if (post.data && session?.user.userId === post.data.author.userId) return <CommunityPostEditor key={post.data.postId} initialPost={post.data} />
  return (
    <Screen header={<TopBar onBack={back} backIcon={ChevronLeft} title="게시글 수정" />}>
      <View style={{ paddingVertical: space.xxxl }}>
        {!session ? <Txt variant="smallStrong">로그인 후 수정할 수 있어요</Txt> : post.loading ? <LoadingState /> : post.error ? (
          <ErrorState offline={isUnreachable(post.error)} message={errorMessage(post.error)} onRetry={post.reload} />
        ) : <Txt variant="smallStrong">내 게시글 목록에서 내가 작성한 글을 선택해주세요.</Txt>}
      </View>
    </Screen>
  )
}

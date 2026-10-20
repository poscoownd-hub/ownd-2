// 사용자 프로필(스택): 아바타·닉네임·소개 → 속성 → 통계 → 팔로우 버튼 → 후기 목록(피드 아이템 재사용)
import { useState } from "react"
import { View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, ErrorState, LoadingState, Screen, TopBar, Txt, space, useToast } from "@ownd/ui"
import { FeedList } from "../../components/FeedList"
import { param } from "../../components/nav"
import { ProfileHeader } from "../../components/ProfileHeader"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useApi } from "../../lib/useApi"

export default function UserProfile() {
  const p = useLocalSearchParams<{ id: string }>()
  const id = param(p.id) ?? ""
  const toast = useToast()
  const prof = useApi(() => api.userProfile(id), ["user-profile", id])
  const [busy, setBusy] = useState(false)
  const follow = async () => {
    if (!prof.data) return
    setBusy(true)
    try {
      const r = prof.data.followedByMe ? await api.unfollow(id) : await api.follow(id)
      prof.setData(() => r)
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const header = <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/feed"))} backIcon={ChevronLeft} title={prof.data?.user.displayName} />
  if (!prof.data)
    return <Screen header={header}>{prof.error ? <ErrorState offline={isUnreachable(prof.error)} message={errorMessage(prof.error)} onRetry={prof.reload} /> : <LoadingState />}</Screen>
  const d = prof.data
  return (
    <Screen header={header} scroll={false} contentStyle={{ paddingHorizontal: 0 }}>
      <FeedList
        load={(cursor) => api.userReviews(id, cursor)}
        deps={[id]}
        hideFacility={false}
        header={
          <View style={{ paddingTop: space.lg }}>
            <ProfileHeader
              p={d}
              action={
                d.isMe ? (
                  <Txt variant="caption" tone="tertiary">내 프로필이에요 · MY 탭에서 편집할 수 있어요</Txt>
                ) : (
                  <Button full kind={d.followedByMe ? "secondary" : "primary"} label={d.followedByMe ? "팔로잉" : "팔로우"} busy={busy} onPress={() => void follow()} />
                )
              }
            />
            <Txt variant="h3" style={{ marginTop: space.sm }}>
              후기 {d.stats.reviews}
            </Txt>
          </View>
        }
        empty={{ title: "아직 공개된 후기가 없어요" }}
      />
    </Screen>
  )
}

// 팔로워/팔로잉 목록(스택). 같은 관계 데이터의 두 뷰 → ViewTabs.
import { useState } from "react"
import { FlatList, RefreshControl, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import type { PublicUser } from "@ownd/core/contract"
import { Avatar, Button, Divider, EmptyState, ErrorState, LoadingState, PAGE_PADDING, Row, Screen, TopBar, Touchable, Txt, ViewTabs, radius, space, useToast } from "@ownd/ui"
import { openUser, param } from "../components/nav"
import { api, errorMessage, isUnreachable, media } from "../lib/api"
import { useSession } from "../lib/session"
import { useApi } from "../lib/useApi"

type Item = PublicUser & { followedByMe: boolean }

function PersonRow({ u, isMe, onToggle }: { u: Item; isMe: boolean; onToggle: () => void }) {
  return (
    <Touchable onPress={() => openUser(u.userId)} style={{ borderRadius: radius.block, marginHorizontal: -space.sm, paddingHorizontal: space.sm }}>
      <Row gap={space.md} style={{ minHeight: 56, paddingVertical: space.sm }}>
        <Avatar name={u.displayName} uri={media(u.avatarUrl)} size={36} />
        <View style={{ flex: 1 }}>
          <Txt variant="bodyStrong">{u.displayName}</Txt>
          {u.bio ? (
            <Txt variant="small" tone="secondary" numberOfLines={1}>
              {u.bio}
            </Txt>
          ) : null}
        </View>
        {!isMe ? <Button kind={u.followedByMe ? "secondary" : "primary"} size="sm" label={u.followedByMe ? "팔로잉" : "팔로우"} onPress={onToggle} /> : null}
      </Row>
    </Touchable>
  )
}

export default function Follows() {
  const p = useLocalSearchParams<{ userId: string; kind?: string; name?: string }>()
  const userId = param(p.userId) ?? ""
  const name = param(p.name)
  const [kind, setKind] = useState<"followers" | "following">(param(p.kind) === "following" ? "following" : "followers")
  const session = useSession()
  const toast = useToast()
  const list = useApi(() => (kind === "followers" ? api.followers(userId) : api.following(userId)), ["follows", userId, kind])
  const toggle = async (u: Item) => {
    try {
      const r = u.followedByMe ? await api.unfollow(u.userId) : await api.follow(u.userId)
      list.setData((d) => (d ? { items: d.items.map((x) => (x.userId === u.userId ? { ...x, followedByMe: r.followedByMe } : x)) } : d))
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  return (
    <Screen scroll={false} contentStyle={{ paddingHorizontal: 0 }} header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))} backIcon={ChevronLeft} title={name ?? "팔로우"} />}>
      <FlatList
        data={list.data?.items ?? []}
        keyExtractor={(u) => u.userId}
        renderItem={({ item }) => <PersonRow u={item} isMe={item.userId === session?.user.userId} onToggle={() => void toggle(item)} />}
        ItemSeparatorComponent={() => <Divider />}
        ListHeaderComponent={
          <View style={{ paddingTop: space.sm }}>
            <ViewTabs
              value={kind}
              onChange={setKind}
              views={[
                { key: "followers", label: "팔로워" },
                { key: "following", label: "팔로잉" },
              ]}
            />
            {list.loading ? <LoadingState /> : null}
            {list.error ? <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} /> : null}
            {list.data && !list.data.items.length ? <EmptyState emoji="👥" title={kind === "followers" ? "아직 팔로워가 없어요" : "아직 팔로우한 사람이 없어요"} /> : null}
          </View>
        }
        contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingBottom: space.xxxl * 2 }}
        refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} />}
      />
    </Screen>
  )
}

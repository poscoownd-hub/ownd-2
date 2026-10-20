// 프로필 머리: 아바타 → 이름·소개 → 속성(활동 지역·관심 종목) → 4칸 통계(팔로워·팔로잉·방문 장소·후기) → 버튼.
// 공개 범위(D21): 닉네임·소개·활동 지역·관심 종목·공개 통계만.
import type { ReactNode } from "react"
import { View } from "react-native"
import { router } from "expo-router"
import { Heart, MapPin } from "lucide-react-native"
import type { PublicProfileRes } from "@ownd/core/contract"
import { sportLabel } from "@ownd/core/contract"
import { Avatar, Property, PropertyList, Row, Tag, Touchable, Txt, color, radius, space } from "@ownd/ui"
import { media } from "../lib/api"
import { regionLabel } from "../lib/labels"

function Stat({ n, label, onPress }: { n: number; label: string; onPress?: () => void }) {
  const inner = (
    <View style={{ alignItems: "center", paddingVertical: space.sm + 2 }}>
      <Txt variant="h3">{n}</Txt>
      <Txt variant="caption" tone="tertiary">
        {label}
      </Txt>
    </View>
  )
  return onPress ? (
    <Touchable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label} ${n}`} style={{ flex: 1 }}>
      {inner}
    </Touchable>
  ) : (
    <View style={{ flex: 1 }}>{inner}</View>
  )
}

export function ProfileHeader({ p, action }: { p: PublicProfileRes; action?: ReactNode }) {
  const openFollows = (kind: "followers" | "following") => router.push({ pathname: "/follows", params: { userId: p.user.userId, kind, name: p.user.displayName } })
  return (
    <View style={{ marginBottom: space.lg }}>
      <Avatar name={p.user.displayName} uri={media(p.user.avatarUrl)} size={64} />
      <Txt variant="pageTitle" style={{ marginTop: space.sm + 2 }}>
        {p.user.displayName}
      </Txt>
      <Txt variant="small" tone={p.user.bio ? "secondary" : "tertiary"} style={{ marginTop: space.xs }}>
        {p.user.bio || "소개가 아직 없어요"}
      </Txt>
      <PropertyList style={{ marginTop: space.md, marginBottom: space.xs }}>
        <Property icon={MapPin} label="활동 지역">
          <Txt variant="small" tone={p.profile.regionCode ? "default" : "tertiary"}>
            {regionLabel(p.profile.regionCode) ?? "정하지 않음"}
          </Txt>
        </Property>
        <Property icon={Heart} label="관심 종목">
          {p.profile.favoriteSports.length ? (
            <Row wrap gap={space.xs}>
              {p.profile.favoriteSports.map((s) => (
                <Tag key={s} label={sportLabel(s)} tone="gray" />
              ))}
            </Row>
          ) : (
            <Txt variant="small" tone="tertiary">
              정하지 않음
            </Txt>
          )}
        </Property>
      </PropertyList>
      <View style={{ flexDirection: "row", borderWidth: 1, borderColor: color.border, borderRadius: radius.card, overflow: "hidden" }}>
        <Stat n={p.stats.followers} label="팔로워" onPress={() => openFollows("followers")} />
        <View style={{ width: 1, backgroundColor: color.border }} />
        <Stat n={p.stats.following} label="팔로잉" onPress={() => openFollows("following")} />
        <View style={{ width: 1, backgroundColor: color.border }} />
        <Stat n={p.stats.visitedFacilities} label="방문 장소" />
        <View style={{ width: 1, backgroundColor: color.border }} />
        <Stat n={p.stats.reviews} label="후기" />
      </View>
      {action ? <View style={{ marginTop: space.md }}>{action}</View> : null}
    </View>
  )
}

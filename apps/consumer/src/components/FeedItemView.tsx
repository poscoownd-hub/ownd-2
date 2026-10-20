// 피드 아이템 = 공개된 후기 1건. 작성자 + "예약 방문 인증 · 방문일"(서버 사실) → 시설 링크 행 → 별점·태그 → 본문 → 사진 2열 → 좋아요·댓글·저장.
// 반응(좋아요·팔로우·저장)은 서버 응답 값으로 갱신한다.
import { useState } from "react"
import { Image, Pressable, View } from "react-native"
import type { FeedItem } from "@ownd/core/contract"
import { Avatar, Button, Row, Tag, Touchable, Txt, color, radius, space, useChangeEdge, useToast } from "@ownd/ui"
import { api, errorMessage, media } from "../lib/api"
import { localDateOf, monthDay } from "../lib/format"
import { useSession } from "../lib/session"
import { CommentsSheet } from "./CommentsSheet"
import { openFacility, openUser } from "./nav"

function ActionButton({ label, active, onPress, a11y }: { label: string; active?: boolean; onPress: () => void; a11y: string }) {
  return (
    <Touchable onPress={onPress} accessibilityRole="button" accessibilityLabel={a11y} style={{ minWidth: 44, height: 44, paddingHorizontal: space.sm, borderRadius: radius.control, flexDirection: "row", alignItems: "center", gap: space.xs }}>
      <Txt variant="small" tone={active ? "accent" : "secondary"}>{label}</Txt>
    </Touchable>
  )
}

export function FeedItemView({ item, onChange, hideFacility }: { item: FeedItem; onChange?: (next: FeedItem) => void; hideFacility?: boolean }) {
  const toast = useToast()
  const session = useSession()
  const [it, setIt] = useState(item)
  const [comments, setComments] = useState(false)
  // 부모가 새 항목(동기화·새로고침)을 주면 그 값으로 맞춘다
  if (useChangeEdge(item)) setIt(item)
  const cur = it
  const update = (next: FeedItem) => {
    setIt(next)
    onChange?.(next)
  }
  const isMe = session?.user.userId === cur.author.userId

  const like = async () => {
    try {
      const r = cur.likedByMe ? await api.unlikeReview(cur.review.reviewId) : await api.likeReview(cur.review.reviewId)
      update({ ...cur, likeCount: r.likeCount, likedByMe: r.likedByMe })
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  const follow = async () => {
    try {
      const r = cur.authorFollowedByMe ? await api.unfollow(cur.author.userId) : await api.follow(cur.author.userId)
      update({ ...cur, authorFollowedByMe: r.followedByMe })
      toast(r.followedByMe ? `${cur.author.displayName}님을 팔로우해요` : "팔로우를 취소했어요")
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  const save = async () => {
    try {
      const r = cur.facilitySavedByMe ? await api.unsaveFacility(cur.facility.facilityId) : await api.saveFacility(cur.facility.facilityId)
      update({ ...cur, facilitySavedByMe: r.saved })
      toast(r.saved ? "저장한 장소에 추가했어요" : "저장을 취소했어요")
    } catch (e) {
      toast(errorMessage(e))
    }
  }
  const photos = cur.photoUrls.map((u) => media(u)).filter((u): u is string => !!u)
  return (
    <View style={{ paddingVertical: space.md }}>
      <Row gap={space.sm + 2}>
        <Pressable onPress={() => openUser(cur.author.userId)} accessibilityLabel={`${cur.author.displayName} 프로필`}>
          <Avatar name={cur.author.displayName} uri={media(cur.author.avatarUrl)} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Txt variant="bodyStrong" onPress={() => openUser(cur.author.userId)} style={{ fontSize: 15 }}>
            {cur.author.displayName}
          </Txt>
          <Txt variant="caption" tone="tertiary">
            예약 방문 인증 · {monthDay(localDateOf(cur.visitedAt))} 방문
          </Txt>
        </View>
        {!isMe ? <Button kind="secondary" size="sm" label={cur.authorFollowedByMe ? "팔로잉" : "팔로우"} onPress={() => void follow()} /> : null}
      </Row>
      {!hideFacility ? (
        <Touchable
          onPress={() => openFacility(cur.facility.facilityId, { channel: "DIRECT" })}
          accessibilityRole="link"
          style={{ marginTop: space.sm, minHeight: 44, paddingHorizontal: space.sm + 2, borderWidth: 1, borderColor: color.border, borderRadius: radius.control, flexDirection: "row", alignItems: "center", gap: space.sm }}
        >
          <Txt variant="smallStrong" style={{ flex: 1 }} numberOfLines={1}>
            {cur.facility.name}
            <Txt variant="small" tone="secondary">
              {cur.spaceName ? ` · ${cur.spaceName}` : ""}
            </Txt>
          </Txt>
          <Txt variant="caption" tone="tertiary">시설 보기</Txt>
        </Touchable>
      ) : null}
      <Row gap={space.xs + 2} wrap style={{ marginTop: space.sm + 2 }}>
        <Txt variant="caption" tone="secondary" accessibilityLabel={`별점 ${cur.review.rating}점`}>별점 {cur.review.rating}/5</Txt>
        {cur.review.tags.map((t) => (
          <Tag key={t} label={t} tone="gray" />
        ))}
      </Row>
      {cur.review.body ? (
        <Txt variant="body" style={{ marginTop: space.sm, fontSize: 15, lineHeight: 23 }}>
          {cur.review.body}
        </Txt>
      ) : null}
      {photos.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs + 2, marginTop: space.sm + 2 }}>
          {photos.map((u) => (
            <Image key={u} source={{ uri: u }} accessibilityLabel="후기 사진" style={{ width: "48.5%", height: 120, borderRadius: radius.block, backgroundColor: color.bgSubtle }} />
          ))}
        </View>
      ) : null}
      {cur.review.reply ? (
        <View style={{ marginTop: space.sm, padding: space.md, borderRadius: radius.block, backgroundColor: color.bgSubtle, gap: 2 }}>
          <Txt variant="caption" tone="secondary">사장님 답변</Txt>
          <Txt variant="small">{cur.review.reply.body}</Txt>
        </View>
      ) : null}
      <Row gap={space.xxs} style={{ marginTop: space.xs, marginLeft: -space.sm }}>
        <ActionButton label={`좋아요 ${cur.likeCount}`} active={cur.likedByMe} a11y={cur.likedByMe ? "좋아요 취소" : "좋아요"} onPress={() => void like()} />
        <ActionButton label={`댓글 ${cur.commentCount}`} a11y="댓글" onPress={() => setComments(true)} />
        <View style={{ flex: 1 }} />
        <ActionButton label={cur.facilitySavedByMe ? "저장됨" : "저장"} active={cur.facilitySavedByMe} a11y={cur.facilitySavedByMe ? "장소 저장 취소" : "장소 저장"} onPress={() => void save()} />
      </Row>
      <CommentsSheet reviewId={cur.review.reviewId} open={comments} onClose={() => setComments(false)} onCountChange={(n) => n !== cur.commentCount && update({ ...cur, commentCount: n })} />
    </View>
  )
}

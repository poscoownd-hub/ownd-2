// 리뷰 페이지(스택): 후기 원문·사진·분류 결과·답변 시트.
import { useState } from "react"
import { Image, ScrollView, View } from "react-native"
import { useLocalSearchParams } from "expo-router"
import { useRouter } from "../../lib/navigation"
import { CalendarClock, ChevronLeft, CircleDot, MessageSquare, Star, Tags, Users } from "lucide-react-native"
import {
  Button,
  Callout,
  ListRow,
  Property,
  PropertyList,
  REVIEW_REPLY_TAG,
  REVIEW_STANCE_TAG,
  REVIEW_STATUS_TAG,
  Row,
  Screen,
  Section,
  Sheet,
  StatusTag,
  Tag,
  TextField,
  TopBar,
  Txt,
  color,
  radius,
  space,
  useToast,
  useOpenEdge,
} from "@ownd/ui"
import { QueryState } from "../../components/QueryState"
import { OwnerEmptyState, OwnerPageHeader } from "../../components/OwnerInlineContent"
import { api, errorMessage, media } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { dateTime, slotRange } from "../../lib/format"
import { aspectLabel, stars, type OwnerReviewItem } from "../../lib/reviews"
import { useApi } from "../../lib/useApi"

export default function ReviewPage() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { current } = useFacilities()
  const fid = current?.facilityId ?? null
  const q = useApi(fid ? () => api.owner.reviews(fid) : null, ["owner-reviews", fid])
  const it = q.data?.items.find((x) => x.review.reviewId === id) ?? null
  return (
    <Screen
      header={<TopBar title="후기" onBack={() => (router.canGoBack() ? router.back() : router.replace("/reviews"))} backIcon={ChevronLeft} />}
      onRefresh={q.refresh}
      refreshing={q.refreshing}
    >
      <QueryState q={q}>
        {() => (it ? <Body it={it} tz={current?.timezone ?? "Asia/Seoul"} reload={q.reload} /> : <OwnerEmptyState emoji="💬" title="후기를 찾을 수 없어요" description="다른 시설의 후기일 수 있어요. 시설을 전환해 보세요." />)}
      </QueryState>
    </Screen>
  )
}

function Body({ it, tz, reload }: { it: OwnerReviewItem; tz: string; reload: () => void }) {
  const r = it.review
  const [replyOpen, setReplyOpen] = useState(false)
  const photos = (it.photoUrls ?? []).map((u) => media(u)).filter((u): u is string => !!u)
  const decisions = it.decisions.filter((d) => d.stance !== "NOT_RELATED")
  return (
    <>
      <OwnerPageHeader emoji="💬" title={`${r.createdBy}님의 후기`} description={`${dateTime(r.createdAt, tz)} 작성 · 이용 완료가 확인된 예약`} />
      <PropertyList>
        <Property icon={Star} label="평점">{`${stars(r.rating)} ${r.rating}`}</Property>
        <Property icon={CalendarClock} label="이용">{slotRange(it.booking.slotStartsAt, it.booking.slotEndsAt, tz)}</Property>
        <Property icon={Users} label="인원">{`${it.booking.partySize}명`}</Property>
        <Property icon={Tags} label="태그">
          {r.tags.length ? (
            <Row wrap gap={space.xs}>
              {r.tags.map((t) => (
                <Tag key={t} label={t} tone="blue" />
              ))}
            </Row>
          ) : (
            <Txt variant="small" tone="tertiary">없음</Txt>
          )}
        </Property>
        <Property icon={CircleDot} label="게시 상태">
          <StatusTag map={REVIEW_STATUS_TAG} value={r.status} />
        </Property>
        <Property icon={MessageSquare} label="답변">
          <StatusTag map={REVIEW_REPLY_TAG} value={r.reply ? "REPLIED" : "WAITING"} />
        </Property>
      </PropertyList>
      <Txt variant="body" style={{ marginBottom: space.lg }}>
        {r.body || "(내용 없이 별점만 남겼어요)"}
      </Txt>
      {photos.length ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }} style={{ marginBottom: space.xl }}>
          {photos.map((u) => (
            <Image key={u} source={{ uri: u }} accessibilityLabel="후기 사진" style={{ width: 140, height: 140, borderRadius: radius.block, backgroundColor: color.bgSubtle }} />
          ))}
        </ScrollView>
      ) : null}
      {r.status === "IN_REVIEW" ? <Callout emoji="⏸️" tone="yellow" style={{ marginBottom: space.lg }}>콘텐츠 기준으로 검토 대기 중이라 소비자 앱·집계에 나오지 않아요.</Callout> : null}

      <Section title="항목별 판단" caption="원문과 별도로 저장된 판단이에요. 신뢰도가 낮으면 '검토 필요'로 집계에서 빠져요.">
        {decisions.length ? (
          decisions.map((d) => (
            <ListRow
              key={d.reviewDecisionId}
              title={aspectLabel(d.aspect)}
              subtitle={`신뢰도 ${Math.round(d.confidence * 100)}%${d.reviewState === "NEEDS_REVIEW" ? " · 검토 필요(집계 제외)" : ""}`}
              right={<StatusTag map={REVIEW_STANCE_TAG} value={d.stance} />}
            />
          ))
        ) : (
          <Txt variant="small" tone="tertiary">이 후기에서 판단된 항목이 없어요.</Txt>
        )}
      </Section>

      <Section title="사장님 답변">
        {r.reply ? (
          <View style={{ gap: space.xs, marginBottom: space.md }}>
            <Txt variant="body">{r.reply.body}</Txt>
            <Txt variant="caption" tone="tertiary">
              {dateTime(r.reply.repliedAt, tz)}
            </Txt>
          </View>
        ) : (
          <Txt variant="small" tone="tertiary" style={{ marginBottom: space.md }}>
            아직 답변하지 않았어요.
          </Txt>
        )}
        <Button kind={r.reply ? "secondary" : "primary"} label={r.reply ? "답변 수정" : "답변 쓰기"} onPress={() => setReplyOpen(true)} />
      </Section>
      <ReplySheet visible={replyOpen} reviewId={r.reviewId} initial={r.reply?.body ?? ""} onClose={() => setReplyOpen(false)} onDone={reload} />
    </>
  )
}

function ReplySheet({ visible, reviewId, initial, onClose, onDone }: { visible: boolean; reviewId: string; initial: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [body, setBody] = useState(initial)
  const [busy, setBusy] = useState(false)
  // 열 때만 기존 답변으로 초기화(열려 있는 동안 동기화로 리뷰가 다시 와도 쓰던 답변 유지)
  if (useOpenEdge(visible)) setBody(initial)
  const submit = async () => {
    setBusy(true)
    try {
      await api.owner.replyReview(reviewId, body.trim())
      toast("답변을 등록했어요 · 소비자 앱 후기에 함께 보여요")
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="답변" footer={<Button full label="답변 등록" busy={busy} disabled={!body.trim()} onPress={submit} />}>
      <TextField value={body} onChangeText={setBody} multiline placeholder="방문해주셔서 감사합니다…" maxLength={1000} hint={`${body.length}/1000`} />
    </Sheet>
  )
}

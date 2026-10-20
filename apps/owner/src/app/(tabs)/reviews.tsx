// 리뷰 탭 = 고객의 목소리. 평점·응답 상태·후기 반응을 요약하고, 후기 목록에서 답변한다.
import { useState } from "react"
import { FlatList, View } from "react-native"
import { Star } from "lucide-react-native"
import { useLocalSearchParams } from "expo-router"
import { useRouter } from "../../lib/navigation"
import { Card, ErrorState, Icon, ListRow, LoadingState, PAGE_PADDING, PageHeader, REVIEW_REPLY_TAG, REVIEW_STATUS_TAG, Row, Screen, Section, Tag, Txt, ViewTabs, space, useChangeEdge } from "@ownd/ui"
import { FacilityTopBar } from "../../components/FacilityTopBar"
import { OwnerEmptyState } from "../../components/OwnerInlineContent"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { shortDate, localParts } from "../../lib/format"
import { aspectLabel, isWaiting, type OwnerReviewItem, type OwnerReviewsRes } from "../../lib/reviews"
import { OwnerStatusBadge } from "../../components/OwnerStatusBadge"
import { useApi } from "../../lib/useApi"

type V = "all" | "unanswered"

export default function Reviews() {
  const params = useLocalSearchParams<{ filter?: string }>()
  const router = useRouter()
  const { current } = useFacilities()
  const fid = current?.facilityId ?? null
  const tz = current?.timezone ?? "Asia/Seoul"
  const q = useApi(fid ? () => api.owner.reviews(fid) : null, ["owner-reviews", fid])
  const [view, setView] = useState<V>(params.filter === "unanswered" ? "unanswered" : "all")
  if (useChangeEdge(params.filter) && params.filter === "unanswered") setView("unanswered")
  const items = q.data?.items ?? []
  const waiting = items.filter(isWaiting)
  const shown = view === "unanswered" ? waiting : items
  return (
    <Screen
      header={<FacilityTopBar homeLink />}
      scroll={false}
      contentStyle={{ paddingHorizontal: 0 }}
    >
      <FlatList
        data={q.data ? shown : []}
        keyExtractor={(it) => it.review.reviewId}
        refreshing={q.refreshing}
        onRefresh={q.refresh}
        contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.lg, paddingBottom: space.xxxl * 2 }}
        ListHeaderComponent={
          <>
            <PageHeader title="리뷰" description="이용 완료가 확인된 예약의 후기만 모여요" />
            {!q.data ? (
              q.error ? <ErrorState message={errorMessage(q.error)} offline={isUnreachable(q.error)} onRetry={q.reload} /> : <LoadingState />
            ) : (
              <Summary d={q.data} waiting={waiting.length} />
            )}
            {q.data ? (
              <ViewTabs<V>
                value={view}
                onChange={setView}
                views={[
                  { key: "all", label: "전체", count: items.length },
                  { key: "unanswered", label: "답변 대기", count: waiting.length },
                ]}
              />
            ) : null}
          </>
        }
        ListEmptyComponent={q.data ? <OwnerEmptyState title={view === "unanswered" ? "답변을 기다리는 후기가 없어요" : "아직 후기가 없어요"} description="이용 완료를 확인한 예약에만 후기를 남길 수 있어요." /> : null}
        renderItem={({ item }) => <ReviewRow it={item} tz={tz} onPress={() => router.push({ pathname: "/review/[id]", params: { id: item.review.reviewId } })} />}
      />
    </Screen>
  )
}

function Summary({ d, waiting }: { d: OwnerReviewsRes; waiting: number }) {
  return (
    <>
      <Card style={{ marginBottom: space.md }}>
        <Row justify="space-between" align="center" gap={space.md}>
          <View style={{ flex: 1, gap: space.xxs }}>
            <Txt variant="caption" tone="tertiary">평균 평점</Txt>
            <Row gap={space.xs} align="center">
              {d.ratingAvg !== null && d.ratingAvg !== undefined ? <Icon as={Star} size={17} color="#D39B12" /> : null}
              <Txt variant="h2" color={d.ratingAvg === null || d.ratingAvg === undefined ? undefined : "#9A6A00"}>{d.ratingAvg === null || d.ratingAvg === undefined ? "–" : d.ratingAvg.toFixed(1)}</Txt>
            </Row>
            <Txt variant="caption" tone="tertiary">후기 {d.reviewCount ?? 0}건</Txt>
          </View>
          <View style={{ width: 1, alignSelf: "stretch", backgroundColor: "#E6E6E6" }} />
          <View style={{ flex: 1, gap: space.xxs, alignItems: "flex-end" }}>
            <Txt variant="caption" tone="tertiary">답변 대기</Txt>
            <OwnerStatusBadge label={`${waiting}건`} tone={waiting ? "warning" : "success"} />
            <Txt variant="caption" tone="tertiary">전체 {d.reviewCount ?? 0}건</Txt>
          </View>
        </Row>
      </Card>
      <Section title="후기 반응" caption={`항목별 반응 · 최소 표본 ${d.minSample ?? 5}건`}>
        {d.aspectSummary.length ? (
          <Card>
            {d.aspectSummary.map((a) => (
              <ListRow
                key={a.aspect}
                title={aspectLabel(a.aspect)}
                subtitle={a.insufficient ? "표본 부족" : `표본 ${a.sample}건`}
                meta={!a.insufficient ? <Row gap={space.xs} wrap><Tag label={`긍정 ${a.positive}`} tone="green" /><Tag label={`부정 ${a.negative}`} tone="red" /><Tag label={`복합 ${a.mixed}`} tone="orange" /></Row> : undefined}
                right={a.insufficient ? <OwnerStatusBadge label="데이터 부족" tone="neutral" /> : undefined}
              />
            ))}
          </Card>
        ) : (
          <Txt variant="small" tone="tertiary">아직 후기 반응이 집계되지 않았어요.</Txt>
        )}
      </Section>
    </>
  )
}

function ReviewRow({ it, tz, onPress }: { it: OwnerReviewItem; tz: string; onPress: () => void }) {
  const r = it.review
  const status = r.status === "PUBLISHED"
    ? { label: REVIEW_REPLY_TAG[r.reply ? "REPLIED" : "WAITING"].label, tone: r.reply ? "success" as const : "warning" as const }
    : { label: REVIEW_STATUS_TAG[r.status].label, tone: r.status === "IN_REVIEW" ? "warning" as const : "neutral" as const }
  return (
    <Card style={{ marginBottom: space.sm }}>
      <ListRow
        title={r.createdBy}
        subtitle={
          <View style={{ gap: space.xxs }}>
            <Row gap={space.xxs} align="center">
              <Icon as={Star} size={14} color="#D39B12" />
              <Txt variant="caption" color="#9A6A00" style={{ fontWeight: "600" }}>{`${r.rating}.0`}</Txt>
            </Row>
            <Txt variant="small" tone="secondary" numberOfLines={2}>{r.body || "내용 없이 별점만 남겼어요."}</Txt>
          </View>
        }
        meta={
          <Row gap={space.xs} wrap>
            <Txt variant="caption" tone="tertiary">{shortDate(localParts(r.createdAt, tz).date)}</Txt>
            <OwnerStatusBadge label={status.label} tone={status.tone} />
            {it.photoUrls?.length ? <Tag label={`사진 ${it.photoUrls.length}`} tone="gray" /> : null}
          </Row>
        }
        chevron
        onPress={onPress}
      />
    </Card>
  )
}

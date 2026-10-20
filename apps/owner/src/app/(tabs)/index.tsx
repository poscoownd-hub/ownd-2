// 사장님 홈: 오늘 핵심 수치와 주요 업무로 바로 들어가는 대시보드.
import { useState } from "react"
import { View } from "react-native"
import { useRouter } from "../../lib/navigation"
import * as Linking from "expo-linking"
import { Divider, ErrorState, LoadingState, Screen, Section, Txt, Touchable, color, radius, space } from "@ownd/ui"
import { OwnerEmptyState } from "../../components/OwnerInlineContent"
import { FacilityFieldSheet } from "../../components/FacilitySheets"
import { FacilityTopBar } from "../../components/FacilityTopBar"
import { OwnerHomeLink } from "../../components/OwnerHomeLink"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { longDate, metricValue, shortDate, todayIn } from "../../lib/format"
import { isWaiting } from "../../lib/reviews"
import { useSession } from "../../lib/session"
import { useApi } from "../../lib/useApi"

const BLUE = "#2383E2"
const SMALL_BUSINESS_365_URL = "https://bigdata.sbiz.or.kr/"

export default function OwnerHome() {
  const router = useRouter()
  const session = useSession()
  const displayName = session?.displayName?.trim()
  const greeting = displayName ? `${displayName.endsWith("님") ? displayName : `${displayName}님`}, 안녕하세요` : "오늘의 운영"
  const { current, list } = useFacilities()
  const facilityId = current?.facilityId ?? null
  const timezone = current?.timezone ?? "Asia/Seoul"
  const today = todayIn(timezone)
  const summary = useApi(facilityId ? () => api.owner.today(facilityId) : null, ["today", facilityId])
  const inquiries = useApi(facilityId ? () => api.owner.inquiries(facilityId, "OPEN") : null, ["owner-inquiries", facilityId, "open"])
  const reviews = useApi(facilityId ? () => api.owner.reviews(facilityId) : null, ["owner-reviews", facilityId])
  const [editingStatus, setEditingStatus] = useState(false)
  const pendingReviews = (reviews.data?.items ?? []).filter(isWaiting)
  const latestReview = [...(reviews.data?.items ?? [])].sort((a, b) => b.review.createdAt.localeCompare(a.review.createdAt))[0]
  const revenue = metricValue(summary.data?.netRevenueToday, "money")
  const bookingCount = metricValue(summary.data?.bookingsToday, "count")
  const showLoading = !!facilityId && !summary.data && !summary.error

  return (
    <Screen
      header={<FacilityTopBar right={<HomeAction label="설정" onPress={() => router.push("/settings")} />} />}
      onRefresh={() => { summary.refresh(); inquiries.refresh(); reviews.refresh() }}
      refreshing={summary.refreshing || inquiries.refreshing || reviews.refreshing}
    >
      <Txt variant="caption" tone="tertiary">{longDate(summary.data?.localDate ?? today)}</Txt>
      <Txt variant="h1" style={{ marginTop: space.xs, marginBottom: space.xs }}>
        {greeting}
      </Txt>
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.xl }}>
        {current ? `${current.name} 운영 현황을 확인해요.` : "시설 운영 현황과 필요한 업무를 확인해요."}
      </Txt>

      {!facilityId ? (
        list.data && !list.data.items.length ? (
          <OwnerEmptyState title="등록된 시설이 없어요" description="시설 관리에서 첫 시설을 등록해요." action={{ label: "시설 관리로 이동", onPress: () => router.push("/facility") }} />
        ) : <LoadingState />
      ) : (
        <>
          {summary.error ? <ErrorState message={errorMessage(summary.error)} offline={isUnreachable(summary.error)} onRetry={summary.reload} /> : null}
          {showLoading ? <LoadingState /> : null}

          <View style={{ padding: space.lg, backgroundColor: "#F3F7FC", borderRadius: radius.card, marginBottom: space.sm }}>
            <Txt variant="caption" tone="secondary">오늘 순매출 · 이용일 기준</Txt>
            <Txt variant="metric" color={revenue.value === null ? color.textTertiary : BLUE} style={{ marginTop: space.xs }}>
              {revenue.value === null ? "집계 중" : `₩${revenue.value}`}
            </Txt>
            <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>총 결제에서 환불을 뺀 금액</Txt>
          </View>

          <View style={{ flexDirection: "row", gap: space.sm, marginBottom: space.xl }}>
            <MetricCard label="오늘 확정 예약" value={bookingCount.value ?? "집계 중"} detail={bookingCount.value === null ? "예약 이용일 기준" : "건"} />
            <MetricCard label="승인 대기" value={summary.data ? String(summary.data.pendingRequests ?? 0) : "집계 중"} detail="예약 신청" />
          </View>

          {current ? (
            <Touchable onPress={() => setEditingStatus(true)} accessibilityRole="button" style={{ marginBottom: space.xl, padding: space.md, borderRadius: radius.card, backgroundColor: color.bgSubtle, flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: space.sm }}>
              <View style={{ flex: 1 }}>
                <Txt variant="smallStrong">영업 상태</Txt>
                <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xxs }}>현재 선택한 시설에만 적용됩니다</Txt>
              </View>
              <Txt variant="smallStrong" color={current.status === "ACTIVE" ? BLUE : color.textSecondary}>
                {current.status === "ACTIVE" ? "운영 중" : current.status === "SUSPENDED" ? "일시 중지" : "확인 필요"} · 변경
              </Txt>
            </Touchable>
          ) : null}

          <Section title="바로가기">
            <OwnerHomeLink
              title="예약 관리"
              description="시간표와 예약 신청을 확인해요"
              value={<Txt variant="smallStrong">{summary.data?.pendingRequests ? `${summary.data.pendingRequests}건 대기` : "예약 보기"}</Txt>}
              onPress={() => router.push({ pathname: "/bookings", params: { view: "schedule" } })}
            />
            <OwnerHomeLink title="시설 관리" description="시설 정보와 공간을 관리해요" value={<Txt variant="smallStrong">열기</Txt>} onPress={() => router.push("/facility")} />
            <OwnerHomeLink
              title="리뷰"
              description="후기를 확인하고 답변해요"
              value={<Txt variant="smallStrong">{reviews.data ? `${pendingReviews.length}건 미답변` : "열기"}</Txt>}
              onPress={() => router.push("/reviews")}
            />
            <OwnerHomeLink title="운영 분석" description="매출·가동률·예약 흐름을 확인해요" value={<Txt variant="smallStrong">열기</Txt>} onPress={() => router.push("/analytics")} />
            <OwnerHomeLink
              title="문의함"
              description="이용자 문의에 답변해요"
              value={<Txt variant="smallStrong">{inquiries.data ? `${inquiries.data.openCount}건 대기` : "열기"}</Txt>}
              onPress={() => router.push("/inquiries")}
            />
            <OwnerHomeLink
              title="소상공인 365"
              description="상권 분석과 경영 정보를 확인해요"
              value={<Txt variant="smallStrong">바로가기</Txt>}
              onPress={() => {
                void Linking.openURL(SMALL_BUSINESS_365_URL).catch(() => {
                  console.warn("소상공인 365 링크를 열지 못했어요.")
                })
              }}
              divider={false}
            />
          </Section>

          <Divider style={{ marginBottom: space.xl }} />
          <Section title="최근 리뷰" action={{ label: "전체 보기", onPress: () => router.push("/reviews") }}>
            {latestReview ? (
              <Touchable onPress={() => router.push({ pathname: "/review/[id]", params: { id: latestReview.review.reviewId } })} accessibilityRole="button" style={{ paddingVertical: space.sm }}>
                <Txt variant="smallStrong">{latestReview.review.createdBy} · 평점 {latestReview.review.rating}/5</Txt>
                <Txt variant="small" tone="secondary" numberOfLines={3} style={{ marginTop: space.xs }}>
                  {latestReview.review.body || "별점만 남긴 후기예요."}
                </Txt>
                <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
                  {shortDate(latestReview.review.createdAt.slice(0, 10))}{latestReview.review.reply ? " · 답변 완료" : " · 답변 대기"}
                </Txt>
              </Touchable>
            ) : reviews.error ? (
              <ErrorState message={errorMessage(reviews.error)} offline={isUnreachable(reviews.error)} onRetry={reviews.reload} />
            ) : (
              <Txt variant="small" tone="tertiary">아직 등록된 리뷰가 없어요.</Txt>
            )}
          </Section>
        </>
      )}
      {current ? <FacilityFieldSheet field={editingStatus ? "status" : null} facility={current} onClose={() => setEditingStatus(false)} onDone={() => { setEditingStatus(false); list.reload(); summary.reload() }} /> : null}
    </Screen>
  )
}

function MetricCard({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <View style={{ flex: 1, minHeight: 84, padding: space.md, backgroundColor: "#FAFAFA", borderWidth: 1, borderColor: color.border, borderRadius: radius.card }}>
      <Txt variant="caption" tone="secondary">{label}</Txt>
      <Txt variant="h3" style={{ marginTop: space.xs }}>{value}</Txt>
      <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xxs }}>{detail}</Txt>
    </View>
  )
}

function HomeAction({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Touchable onPress={onPress} accessibilityRole="button" style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: space.xs }}>
      <Txt variant="caption" tone="secondary">{label}</Txt>
    </Touchable>
  )
}

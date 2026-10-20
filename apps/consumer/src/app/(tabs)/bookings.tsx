// 예약 탭: 같은 예약 목록의 필터 뷰 [다가오는 · 지난 · 취소/실패] (데이터베이스 뷰). 상태는 서버 값 그대로.
import { useMemo, useState } from "react"
import { FlatList, RefreshControl, View } from "react-native"
import { router } from "expo-router"
import type { BookingDetail } from "@ownd/core/contract"
import { Divider, EmptyState, ErrorState, LoadingState, PAGE_PADDING, Screen, TopBar, Txt, ViewTabs, space, useNow } from "@ownd/ui"
import { BookingRow } from "../../components/BookingRow"
import { openBooking } from "../../components/nav"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useApi } from "../../lib/useApi"

type ViewKey = "UPCOMING" | "PAST" | "CLOSED"
const ENDED = ["CANCELLED", "EXPIRED", "PAYMENT_FAILED", "REJECTED"]

function viewOf(b: BookingDetail, now: number): ViewKey {
  if (ENDED.includes(b.booking.status)) return "CLOSED"
  if (b.booking.status === "COMPLETED" || new Date(b.booking.slotEndsAt).getTime() <= now) return "PAST"
  return "UPCOMING"
}

export default function Bookings() {
  const list = useApi(() => api.myBookings(), ["my-bookings"])
  const [view, setView] = useState<ViewKey>("UPCOMING")
  // 1분마다 다시 나눠 이용 시간이 지난 예약이 '지난'으로 옮겨 간다
  const now = useNow(60_000)
  const groups = useMemo(() => {
    const g: Record<ViewKey, BookingDetail[]> = { UPCOMING: [], PAST: [], CLOSED: [] }
    for (const b of list.data?.items ?? []) g[viewOf(b, now)].push(b)
    g.UPCOMING.sort((a, b) => a.booking.slotStartsAt.localeCompare(b.booking.slotStartsAt))
    g.PAST.sort((a, b) => b.booking.slotStartsAt.localeCompare(a.booking.slotStartsAt))
    g.CLOSED.sort((a, b) => b.booking.updatedAt.localeCompare(a.booking.updatedAt))
    return g
  }, [list.data, now])
  const items = groups[view]
  const header = (
    <View style={{ paddingTop: space.sm }}>
      <ViewTabs
        value={view}
        onChange={setView}
        views={[
          { key: "UPCOMING", label: "다가오는", count: list.data ? groups.UPCOMING.length : undefined },
          { key: "PAST", label: "지난", count: list.data ? groups.PAST.length : undefined },
          { key: "CLOSED", label: "취소/실패", count: list.data ? groups.CLOSED.length : undefined },
        ]}
      />
      {list.loading ? <LoadingState /> : null}
      {list.error ? <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} /> : null}
      {list.data && items.length === 0 ? (
        view === "UPCOMING" ? (
          <EmptyState title="다가오는 예약이 없어요" description="홈에서 운동할 곳을 찾아보세요." action={{ label: "홈으로 가기", onPress: () => router.navigate("/home") }} />
        ) : (
          <EmptyState title={view === "PAST" ? "지난 예약이 없어요" : "취소·실패한 예약이 없어요"} />
        )
      ) : null}
    </View>
  )
  return (
    <Screen
      scroll={false}
      contentStyle={{ paddingHorizontal: 0 }}
      header={
        <TopBar
          left={
            <Txt variant="h3" style={{ paddingLeft: space.md }}>
              예약
            </Txt>
          }
        />
      }
    >
      <FlatList
        data={items}
        keyExtractor={(b) => b.booking.bookingId}
        renderItem={({ item }) => <BookingRow b={item} onPress={() => openBooking(item.booking.bookingId)} />}
        ItemSeparatorComponent={() => <Divider />}
        ListHeaderComponent={header}
        contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingBottom: space.xxxl * 2 }}
        refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} />}
      />
    </Screen>
  )
}

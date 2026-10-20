// 저장한 장소(MY → 스택): 서버 saved_facilities. 탭하면 시설 상세(유입 경로 SAVED).
import { FlatList, RefreshControl, View } from "react-native"
import { router } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Divider, EmptyState, ErrorState, LoadingState, PAGE_PADDING, PageHeader, Screen, TopBar, space } from "@ownd/ui"
import { track } from "../analytics/queue"
import { FacilityRow } from "../components/FacilityRow"
import { openFacility } from "../components/nav"
import { api, errorMessage, isUnreachable } from "../lib/api"
import { useApi } from "../lib/useApi"

export default function Saved() {
  const list = useApi(() => api.savedFacilities(), ["saved"])
  return (
    <Screen scroll={false} contentStyle={{ paddingHorizontal: 0 }} header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))} backIcon={ChevronLeft} title="저장한 장소" />}>
      <FlatList
        data={list.data?.items ?? []}
        keyExtractor={(f) => f.facilityId}
        renderItem={({ item, index }) => (
          <FacilityRow
            facility={item}
            hideSportEmoji
            onPress={() => {
              track("facility_clicked", { facilityId: item.facilityId, props: { position: index + 1, viewMode: "LIST", source: "SAVED" } })
              openFacility(item.facilityId, { channel: "SAVED" })
            }}
          />
        )}
        ItemSeparatorComponent={() => <Divider />}
        ListHeaderComponent={
          <View style={{ paddingTop: space.lg }}>
            <PageHeader title="저장한 장소" description="시설 상세나 피드에서 저장한 곳이에요." />
            {list.loading ? <LoadingState /> : null}
            {list.error ? <ErrorState offline={isUnreachable(list.error)} message={errorMessage(list.error)} onRetry={list.reload} /> : null}
            {list.data && !list.data.items.length ? <EmptyState title="저장한 장소가 없어요" description="시설 상세 오른쪽 위 저장 버튼으로 모아둘 수 있어요." /> : null}
          </View>
        }
        contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingBottom: space.xxxl * 2 }}
        refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={list.refresh} />}
      />
    </Screen>
  )
}

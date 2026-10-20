// 내 후기(MY → 스택): 내가 쓴 공개 후기(피드 아이템 재사용). 쓸 수 있는 후기는 예약 탭의 '지난' 예약에서 시작한다.
import { View } from "react-native"
import { router } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { PageHeader, Screen, TopBar, space } from "@ownd/ui"
import { FeedList } from "../components/FeedList"
import { api } from "../lib/api"
import { useSession } from "../lib/session"

export default function MyReviews() {
  const session = useSession()
  const me = session?.user.userId ?? ""
  return (
    <Screen scroll={false} contentStyle={{ paddingHorizontal: 0 }} header={<TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/my"))} backIcon={ChevronLeft} title="내 후기" />}>
      <FeedList
        load={(cursor) => api.userReviews(me, cursor)}
        deps={[me]}
        header={
          <View style={{ paddingTop: space.lg }}>
            <PageHeader title="내 후기" description="이용을 마친 예약에 남긴 후기예요. 공개된 후기는 피드에도 보여요." />
          </View>
        }
        empty={{ title: "아직 남긴 후기가 없어요", description: "예약 탭의 ‘지난’ 예약에서 이용 완료된 예약에 후기를 쓸 수 있어요." }}
      />
    </Screen>
  )
}

// 모든 주요 기능은 홈 대시보드에서 진입한다. 내부 화면 라우트는 Tabs 안에 두고 하단 아이콘 바는 표시하지 않는다.
import { Tabs } from "expo-router"

export default function TabsLayout() {
  return (
    <Tabs screenOptions={{ headerShown: false, tabBarStyle: { display: "none" } }}>
      <Tabs.Screen name="index" options={{ title: "홈" }} />
      <Tabs.Screen name="bookings" options={{ title: "예약" }} />
      <Tabs.Screen name="facility" options={{ title: "시설" }} />
      <Tabs.Screen name="reviews" options={{ title: "리뷰" }} />
      <Tabs.Screen name="analytics" options={{ title: "분석" }} />
    </Tabs>
  )
}

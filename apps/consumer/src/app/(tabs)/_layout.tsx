// 하단 탭: 홈 · 커뮤니티 · MY (예약은 MY의 예약 내역에서 진입). 피드·채팅은 커뮤니티 상단 버튼으로 오간다(10/18), 옛 주소용으로 숨긴 화면만 남김
// 탐색 탭은 없앴다(10/18). 장소 검색은 홈 검색창이 맡는다. "/"는 app/index.tsx가 홈으로 넘긴다.
import { Tabs } from "expo-router"
import { House, UserRound, Users } from "lucide-react-native"
import { notionTabScreenOptions, tabIcon } from "@ownd/ui"

export default function TabsLayout() {
  return (
    <Tabs screenOptions={notionTabScreenOptions}>
      <Tabs.Screen name="home" options={{ title: "홈", tabBarIcon: tabIcon(House) }} />
      <Tabs.Screen name="community" options={{ title: "커뮤니티", tabBarIcon: tabIcon(Users) }} />
      <Tabs.Screen name="feed" options={{ title: "피드", href: null }} />
      <Tabs.Screen name="chat" options={{ title: "채팅", href: null }} />
      <Tabs.Screen name="bookings" options={{ title: "예약", href: null }} />
      <Tabs.Screen name="my" options={{ title: "MY", tabBarIcon: tabIcon(UserRound) }} />
    </Tabs>
  )
}

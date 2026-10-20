// 커뮤니티 탭: 상단 둥근 긴 버튼 [피드 · 채팅 · 게시판]을 누르거나 가로로 밀어 오간다(10/18 피드·채팅 탭을 여기로 합침).
// 주소 ?view=feed|chat|board 로 바로 열 수 있다(/feed·/chat 은 이 화면으로 넘어온다).
import { View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { PAGE_PADDING, Screen, TopBar, space } from "@ownd/ui"
import { COMMUNITY_VIEWS, CommunitySwitch, type CommunityView } from "../../components/community/CommunitySwitch"
import { BoardPane, ChatPane, FeedPane, useMyChats } from "../../components/community/CommunityPanes"
import { param } from "../../components/nav"

export default function Community() {
  const params = useLocalSearchParams<{ view?: string }>()
  const asked = param(params.view)
  const view: CommunityView = COMMUNITY_VIEWS.some((v) => v.key === asked) ? (asked as CommunityView) : "board"
  const chats = useMyChats()
  const unreadChat = !!chats.data?.items.some((chat) => chat.unread)
  return (
    <Screen scroll={false} contentStyle={{ paddingHorizontal: 0 }} header={<TopBar title="커뮤니티" />}>
      <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
        <CommunitySwitch value={view} onChange={(next) => router.setParams({ view: next })} unreadChat={unreadChat} />
      </View>
      {view === "feed" ? <FeedPane /> : view === "chat" ? <ChatPane list={chats} /> : <BoardPane />}
    </Screen>
  )
}

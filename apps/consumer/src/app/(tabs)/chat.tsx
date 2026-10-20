// 채팅 목록은 커뮤니티 탭 안으로 합쳤다(10/18). 기존 주소(/chat, 채팅방 뒤로가기 등)는 커뮤니티의 채팅으로 넘긴다.
import { Redirect } from "expo-router"

export default function Chat() {
  return <Redirect href={{ pathname: "/community", params: { view: "chat" } }} />
}

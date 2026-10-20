// 피드는 커뮤니티 탭 안으로 합쳤다(10/18). 기존 주소(/feed, 홈의 피드 바로가기 등)는 커뮤니티의 피드로 넘긴다.
import { Redirect } from "expo-router"

export default function Feed() {
  return <Redirect href={{ pathname: "/community", params: { view: "feed" } }} />
}

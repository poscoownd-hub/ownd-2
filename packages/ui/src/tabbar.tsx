// expo-router <Tabs> 공통 스타일: 흰 바탕, 위쪽 1px 선, 회색 아이콘, 선택은 진한 검정(노션 모바일 하단 바)
import type { ColorValue } from "react-native"
import type { LucideIcon } from "lucide-react-native"
import { color, fontFamily, icon as iconToken } from "./tokens"

export const notionTabScreenOptions = {
  headerShown: false,
  tabBarActiveTintColor: color.text,
  tabBarInactiveTintColor: color.textTertiary,
  tabBarStyle: { backgroundColor: color.bg, borderTopColor: color.border, borderTopWidth: 1, elevation: 0, shadowOpacity: 0 },
  tabBarLabelStyle: { fontFamily, fontSize: 11, fontWeight: "500" as const },
}

/** 탭 아이콘 렌더러: focused면 선을 조금 굵게 */
export function tabIcon(As: LucideIcon) {
  // color는 expo-router Tabs가 ColorValue로 넘긴다(우리는 문자열 토큰만 쓰므로 문자열로 전달)
  return ({ color: c, focused }: { color: ColorValue; focused: boolean; size: number }) => <As size={22} color={c as string} strokeWidth={focused ? 2 : iconToken.stroke} />
}

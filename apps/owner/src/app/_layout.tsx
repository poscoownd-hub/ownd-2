// 루트: 안전 영역·토스트·동기화(3초 폴링)·내 시설 목록 + 스택(하단 탭 + 예약/리뷰/공간 페이지 + 설정 + 개발용 로그인).
import { useEffect } from "react"
import { Stack, useRouter, useSegments } from "expo-router"
import { useFonts } from "expo-font"
import { StatusBar } from "expo-status-bar"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { FontFamilyProvider, LoadingState, ToastProvider, color } from "@ownd/ui"
import { Platform, View } from "react-native"
import { hydrateStorage, takeLoginHandoff, useStorageReady } from "@ownd/app"
import { FacilitiesProvider } from "../lib/facilities"
import { setSession, useSession } from "../lib/session"
import { SyncProvider } from "../lib/sync"
import { NotificationsProvider } from "../lib/notifications"

/** 개발용 로그인 전에는 로그인 화면으로 */
// 네이티브: 저장된 로그인 세션을 디스크에서 먼저 불러온다(웹은 즉시 준비)
void hydrateStorage()
// 소비자 앱 로그인 화면(8081, ownd partners)에서 넘어온 Google 로그인: 라우터가 주소를 바꾸기 전에 토큰을 꺼내 두고 이전 세션은 지운다
if (takeLoginHandoff()) setSession(null)

const OWNER_FONT_FAMILY = "NoonnuBasicGothicRegular"

function AuthGate() {
  const session = useSession()
  const segments = useSegments()
  const router = useRouter()
  const onLogin = segments[0] === "login"
  useEffect(() => {
    if (!session && !onLogin) router.replace("/login")
    else if (session && onLogin) router.replace("/")
  }, [session, onLogin, router])
  return null
}

export default function RootLayout() {
  const [fontLoaded, fontError] = useFonts({
    [OWNER_FONT_FAMILY]: Platform.OS === "web"
      ? require("../../../../NoonnuBasicGothicRegular.otf")
      : require("../../../../NoonnuBasicGothicRegular.ttf"),
  })
  const ready = useStorageReady()
  useEffect(() => {
    if (fontError) console.error("사장님 앱 글꼴을 불러오지 못했습니다.", fontError)
  }, [fontError])
  if (!ready || (!fontLoaded && !fontError))
    return (
      <SafeAreaProvider>
        <View style={{ flex: 1, justifyContent: "center", backgroundColor: color.bg }}>
          <LoadingState />
        </View>
      </SafeAreaProvider>
    )
  return (
    <SafeAreaProvider>
      <FontFamilyProvider active family={fontLoaded ? OWNER_FONT_FAMILY : undefined}>
        <ToastProvider>
          <SyncProvider>
            <NotificationsProvider>
              <FacilitiesProvider>
                <StatusBar style="dark" />
                <AuthGate />
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg } }}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen name="login" />
                </Stack>
              </FacilitiesProvider>
            </NotificationsProvider>
          </SyncProvider>
        </ToastProvider>
      </FontFamilyProvider>
    </SafeAreaProvider>
  )
}

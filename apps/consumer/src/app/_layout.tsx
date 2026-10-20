// 루트: 안전 영역·토스트·동기화(3초 폴링)·대화형 검색 상태 + 스택(탭 + 상세 화면들 + 테스트 결제 모달).
import { useEffect } from "react"
import { Stack, useRouter, useSegments } from "expo-router"
import { useFonts } from "expo-font"
import { StatusBar } from "expo-status-bar"
import { SafeAreaProvider } from "react-native-safe-area-context"
import { FontFamilyProvider, LoadingState, ToastProvider, color } from "@ownd/ui"
import { Platform, View } from "react-native"
import { hydrateStorage, useStorageReady } from "@ownd/app"
import "../analytics/queue"
import { api } from "../lib/api"
import { setActivityRegion } from "../lib/region"
import { useSession } from "../lib/session"
import { useSession as useOwnerSession } from "../../../owner/src/lib/session"
import { SyncProvider } from "../lib/sync"
import { NotificationsProvider } from "../lib/notifications"
import { SearchProvider } from "../search/SearchContext"

/** 개발용 로그인 전에는 로그인 화면으로. 로그인되면 서버 프로필의 활동 지역을 검색 기준 위치로 쓴다 */
// 네이티브: 저장된 로그인 세션을 디스크에서 먼저 불러온다(웹은 즉시 준비)
void hydrateStorage()

function AuthGate() {
  const session = useSession()
  const ownerSession = useOwnerSession()
  const segments = useSegments()
  const router = useRouter()
  const onLogin = segments[0] === "login"
  const onPartner = segments[0] === "partner"
  // 역할에 맞는 화면만 연다. 사장님 로그아웃도 같은 로그인 화면으로 돌아온다.
  useEffect(() => {
    if (ownerSession) {
      if (!onPartner) router.replace("/partner")
    } else if (session) {
      if (onLogin || onPartner) router.replace("/home")
    } else if (!onLogin) router.replace("/login")
  }, [session, ownerSession, onLogin, onPartner, router])
  // 로그인한 사용자가 바뀔 때만 활동 지역을 다시 읽는다(이전 사용자의 늦은 응답은 버림)
  const userId = session?.user.userId ?? null
  useEffect(() => {
    if (!userId) return
    let alive = true
    api
      .myProfile()
      .then((p) => alive && setActivityRegion(p.profile.regionCode))
      .catch(() => {
        /* 소셜 라우트 미기동 등: 기본 지역 사용 */
      })
    return () => {
      alive = false
    }
  }, [userId])
  return null
}

const APP_FONT_FAMILY = "NoonnuBasicGothicRegular"

export default function RootLayout() {
  const [fontLoaded, fontError] = useFonts({
    [APP_FONT_FAMILY]: Platform.OS === "web"
      ? require("../../../../NoonnuBasicGothicRegular.otf")
      : require("../../../../NoonnuBasicGothicRegular.ttf"),
  })
  const ready = useStorageReady()
  useEffect(() => {
    if (fontError) console.error("소비자 앱 글꼴을 불러오지 못했습니다.", fontError)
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
      <FontFamilyProvider family={fontLoaded ? APP_FONT_FAMILY : undefined}>
        <ToastProvider>
          <SyncProvider>
            <NotificationsProvider>
              <SearchProvider>
                <StatusBar style="dark" />
                <AuthGate />
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: color.bg } }}>
                  <Stack.Screen name="(tabs)" />
                  <Stack.Screen name="my-posts" />
                  <Stack.Screen name="login" />
                  <Stack.Screen name="partner" />
                  <Stack.Screen name="pay/[ref]" options={{ presentation: "modal" }} />
                </Stack>
              </SearchProvider>
            </NotificationsProvider>
          </SyncProvider>
        </ToastProvider>
      </FontFamilyProvider>
    </SafeAreaProvider>
  )
}

// 같은 APK의 사장님 영역. 화면은 기존 owner 앱을 재사용하고 역할별 공급자만 연결한다.
import { Redirect, Stack } from "expo-router"
import { FontFamilyProvider } from "@ownd/ui"
import { FacilitiesProvider } from "../../../../owner/src/lib/facilities"
import { NotificationsProvider } from "../../../../owner/src/lib/notifications"
import { useSession } from "../../../../owner/src/lib/session"
import { SyncProvider } from "../../../../owner/src/lib/sync"

export default function PartnerLayout() {
  const session = useSession()
  if (!session) return <Redirect href="/login" />
  return (
    <FontFamilyProvider active family="NoonnuBasicGothicRegular">
      <SyncProvider>
        <NotificationsProvider>
          <FacilitiesProvider>
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="(tabs)" />
            </Stack>
          </FacilitiesProvider>
        </NotificationsProvider>
      </SyncProvider>
    </FontFamilyProvider>
  )
}

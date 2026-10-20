// 사장님 앱 상단: 시설 전환, 작은 알림 아이콘, 상세 화면의 홈 링크.
import { useState, type ReactNode } from "react"
import { useRouter } from "../lib/navigation"
import { Bell, Home as HomeIcon } from "lucide-react-native"
import { View } from "react-native"
import { Banner, Icon, ListRow, Row, Sheet, Touchable, TopBar, Txt, color, radius, space } from "@ownd/ui"
import { useFacilities } from "../lib/facilities"
import { setCurrentFacility } from "../lib/session"
import { useNotifications } from "../lib/notifications"
import { useSync } from "../lib/sync"

export function FacilityTopBar({ right, homeLink = false }: { right?: ReactNode; homeLink?: boolean }) {
  const router = useRouter()
  const { facilities, current } = useFacilities()
  const { offline } = useSync()
  const { unreadCount } = useNotifications()
  const [open, setOpen] = useState(false)
  return (
    <>
      <TopBar
        left={
          <Touchable
            onPress={() => setOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="시설 전환"
            style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: space.sm, borderRadius: radius.control, flexShrink: 1 }}
          >
            <Txt variant="smallStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
              {current ? `${current.name} · 시설 전환` : "시설 불러오는 중"}
            </Txt>
          </Touchable>
        }
        right={
          <Row gap={space.xs}>
            {homeLink ? <HomeAction onPress={() => router.replace("/")} /> : null}
            <NotificationAction count={unreadCount} onPress={() => router.push("/notifications")} />
            {right}
          </Row>
        }
      />
      {offline ? <Banner tone="red" text="서버에 연결할 수 없어요 · 다시 연결되면 자동으로 새로고침해요" /> : null}
      <Sheet visible={open} onClose={() => setOpen(false)} title="시설 전환">
        {facilities.map((f) => (
          <ListRow
            key={f.facilityId}
            title={f.name}
            subtitle={f.regionLabel}
            right={f.facilityId === current?.facilityId ? <Txt variant="caption" tone="accent">선택됨</Txt> : undefined}
            onPress={() => {
              setCurrentFacility(f.facilityId)
              setOpen(false)
            }}
          />
        ))}
        <Txt variant="caption" tone="tertiary" style={{ marginTop: space.sm }}>
          멤버십이 있는 시설만 보여요. 새 시설은 홈에서 시설 관리로 이동해 등록해요.
        </Txt>
      </Sheet>
    </>
  )
}

function HomeAction({ onPress }: { onPress: () => void }) {
  return (
    <Touchable onPress={onPress} accessibilityRole="button" accessibilityLabel="홈으로" style={{ minHeight: 44, justifyContent: "center", paddingHorizontal: space.xs, borderRadius: radius.control }}>
      <Row gap={space.xxs}>
        <Icon as={HomeIcon} size={14} tone="secondary" />
        <Txt variant="caption" tone="secondary">홈</Txt>
      </Row>
    </Touchable>
  )
}

function NotificationAction({ count, onPress }: { count: number; onPress: () => void }) {
  return (
    <Touchable onPress={onPress} accessibilityRole="button" accessibilityLabel={count ? `알림, 읽지 않은 ${count}개` : "알림"} style={{ width: 40, height: 44, justifyContent: "center", alignItems: "center", borderRadius: radius.control }}>
      <View>
        <Icon as={Bell} size={16} color={color.textSecondary} />
        {count > 0 ? (
          <View style={{ position: "absolute", right: -8, top: -6, minWidth: 14, height: 14, paddingHorizontal: 2, borderRadius: 7, backgroundColor: "#C83D3D", alignItems: "center", justifyContent: "center" }}>
            <Txt variant="caption" color="#FFFFFF" style={{ fontSize: 9, lineHeight: 11, fontWeight: "700" }}>{count > 99 ? "99+" : count}</Txt>
          </View>
        ) : null}
      </View>
    </Touchable>
  )
}

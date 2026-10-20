// 앱 알림(두 앱 공용): 받은 알림함 상태 + 기기 알림(Android 알림창).
// - 서버 알림함을 동기화 tick(3초 폴링, 포그라운드)마다, 백그라운드에서는 30초마다 다시 읽는다.
// - 새로 생긴 안 읽은 알림은 기기 알림으로 띄운다(앱 프로세스가 살아 있는 동안). 처음 로그인했을 때 이미 있던 알림은 띄우지 않는다.
// - 기기 알림이나 목록을 누르면 해당 예약·문의 화면으로 가고 읽음 처리한다.
// - 앱이 완전히 꺼진 상태의 원격 푸시(FCM)는 아직 연결하지 않았다.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { Platform } from "react-native"
import * as Notifications from "expo-notifications"
import { router } from "expo-router"
import type { AppNotification, NotificationListRes } from "@ownd/core/contract"
import { readJson, writeJson } from "./storage"
import { useAppState } from "./sync"

const native = Platform.OS !== "web"
const CHANNEL = "ownd-default"
const BACKGROUND_POLL_MS = 30_000
const MAX_ALERTS_PER_POLL = 3

if (native) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  })
}

/** 알림이 가리키는 화면(두 앱 모두 /booking/[id], /inquiry/[id]) */
export function notificationHref(n: Pick<AppNotification, "bookingId" | "inquiryId" | "kind">): string | null {
  if (n.kind === "INQUIRY_MESSAGE" && n.inquiryId) return `/inquiry/${n.inquiryId}`
  if (n.bookingId) return `/booking/${n.bookingId}`
  if (n.inquiryId) return `/inquiry/${n.inquiryId}`
  return null
}

export interface NotificationsState {
  items: AppNotification[]
  unreadCount: number
  loaded: boolean
  error: unknown
  refresh: () => Promise<void>
  markRead: (ids?: string[]) => Promise<void>
  open: (n: AppNotification) => void
}

type Inbox = Pick<NotificationsState, "items" | "unreadCount" | "loaded" | "error">
const EMPTY: Inbox = { items: [], unreadCount: 0, loaded: false, error: null }

async function ensurePermission(channelName: string): Promise<void> {
  if (!native) return
  try {
    // Android 13+: 채널이 있어야 권한 요청 창이 뜬다
    if (Platform.OS === "android") await Notifications.setNotificationChannelAsync(CHANNEL, { name: channelName, importance: Notifications.AndroidImportance.HIGH })
    const cur = await Notifications.getPermissionsAsync()
    if (cur.status !== "granted" && cur.canAskAgain) await Notifications.requestPermissionsAsync()
  } catch {
    /* 권한을 못 받아도 앱 안 알림함은 그대로 쓴다 */
  }
}

async function present(n: AppNotification): Promise<void> {
  try {
    await Notifications.scheduleNotificationAsync({
      content: { title: n.title, body: n.body, data: { notificationId: n.notificationId, url: notificationHref(n) } },
      trigger: Platform.OS === "android" ? { channelId: CHANNEL } : null,
    })
  } catch {
    /* 권한 거부 등 */
  }
}

export function createNotifications(o: {
  /** 로그인한 수신자 ID(없으면 로그아웃) */
  useRecipientId: () => string | null
  useTick: () => number
  /** 통합 앱에서는 역할별 경로를 쓰는 라우터를 주입한다. */
  useNavigation?: () => Pick<typeof router, "push">
  /** 샘플은 앱 안 알림함만 쓰고 실제 기기 알림은 만들지 않는다. */
  useDeviceAlertsEnabled?: () => boolean
  list: () => Promise<NotificationListRes>
  markRead: (ids?: string[]) => Promise<{ unreadCount: number }>
  /** 마지막으로 기기 알림을 띄운 시각 보관 키 */
  seenKey: string
  channelName: string
}) {
  const Ctx = createContext<NotificationsState>({ ...EMPTY, loaded: false, refresh: async () => {}, markRead: async () => {}, open: () => {} })

  const useNavigation = o.useNavigation ?? (() => router)
  const useDeviceAlertsEnabled = o.useDeviceAlertsEnabled ?? (() => true)

  function NotificationsProvider({ children }: { children: ReactNode }) {
    const navigation = useNavigation()
    const deviceAlertsEnabled = useDeviceAlertsEnabled()
    const who = o.useRecipientId()
    const tick = o.useTick()
    const appState = useAppState()
    const [state, setState] = useState<Inbox>(EMPTY)
    const whoRef = useRef(who)
    useEffect(() => {
      whoRef.current = who
      setState(EMPTY)
      if (who && deviceAlertsEnabled) void ensurePermission(o.channelName)
    }, [who, deviceAlertsEnabled])

    const refresh = useCallback(async () => {
      const me = whoRef.current
      if (!me) return
      try {
        const res = await o.list()
        if (whoRef.current !== me) return
        setState({ items: res.items, unreadCount: res.unreadCount, loaded: true, error: null })
        if (!native || !deviceAlertsEnabled) return
        const newest = res.items[0]?.createdAt ?? new Date(0).toISOString()
        const seen = readJson<{ who: string; at: string } | null>(o.seenKey, null)
        if (!seen || seen.who !== me) {
          writeJson(o.seenKey, { who: me, at: newest }) // 처음: 이미 있던 알림은 띄우지 않는다
          return
        }
        const fresh = res.items.filter((n) => !n.readAt && n.createdAt > seen.at).reverse()
        if (fresh.length) writeJson(o.seenKey, { who: me, at: newest })
        for (const n of fresh.slice(-MAX_ALERTS_PER_POLL)) await present(n)
      } catch (e) {
        if (whoRef.current === me) setState((s) => ({ ...s, loaded: true, error: e }))
      }
    }, [deviceAlertsEnabled])

    // 포그라운드: 동기화 tick마다
    useEffect(() => {
      if (who && appState === "active") void refresh()
    }, [who, tick, appState, refresh])

    // 백그라운드: 바로 한 번, 이후 프로세스가 살아 있는 동안 30초마다
    useEffect(() => {
      if (!who || appState === "active") return
      void refresh()
      const id = setInterval(() => void refresh(), BACKGROUND_POLL_MS)
      return () => clearInterval(id)
    }, [who, appState, refresh])

    const markRead = useCallback(
      async (ids?: string[]) => {
        if (!whoRef.current) return
        const at = new Date().toISOString()
        setState((s) => {
          const items = s.items.map((n) => (!n.readAt && (!ids || ids.includes(n.notificationId)) ? { ...n, readAt: at } : n))
          return { ...s, items, unreadCount: items.filter((n) => !n.readAt).length }
        })
        try {
          const r = await o.markRead(ids)
          setState((s) => ({ ...s, unreadCount: r.unreadCount }))
        } catch {
          void refresh()
        }
      },
      [refresh],
    )

    const open = useCallback(
      (n: AppNotification) => {
        if (!n.readAt) void markRead([n.notificationId])
        const href = notificationHref(n)
        if (href) navigation.push(href as never)
      },
      [markRead, navigation],
    )

    // 기기 알림을 눌렀을 때(앱이 켜져 있거나 알림으로 다시 열렸을 때)
    useEffect(() => {
      if (!native || !who || !deviceAlertsEnabled) return
      const go = (r: Notifications.NotificationResponse | null) => {
        const data = r?.notification.request.content.data as { notificationId?: unknown; url?: unknown } | undefined
        if (typeof data?.notificationId === "string") void markRead([data.notificationId])
        if (typeof data?.url === "string") navigation.push(data.url as never)
      }
      const last = Notifications.getLastNotificationResponse()
      if (last) {
        go(last)
        Notifications.clearLastNotificationResponse()
      }
      const sub = Notifications.addNotificationResponseReceivedListener(go)
      return () => sub.remove()
    }, [who, markRead, navigation, deviceAlertsEnabled])

    return <Ctx.Provider value={{ ...state, refresh, markRead, open }}>{children}</Ctx.Provider>
  }

  return { NotificationsProvider, useNotifications: (): NotificationsState => useContext(Ctx) }
}

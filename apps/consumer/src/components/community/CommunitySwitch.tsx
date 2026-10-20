// 커뮤니티 상단의 둥근 긴 버튼: [피드 · 채팅 · 게시판]. 칸을 누르거나 버튼 위를 가로로 밀어 오간다.
// 검은 손잡이가 손가락을 따라 움직이고, 손을 떼면 가장 가까운 칸으로 붙는다.
import { useEffect, useMemo, useRef, useState } from "react"
import { Animated, PanResponder, Pressable, View, type LayoutChangeEvent } from "react-native"
import { Txt, color } from "@ownd/ui"

export type CommunityView = "feed" | "chat" | "board"
export const COMMUNITY_VIEWS: { key: CommunityView; label: string }[] = [
  { key: "feed", label: "피드" },
  { key: "chat", label: "채팅" },
  { key: "board", label: "게시판" },
]

const HEIGHT = 44
const PAD = 4
const LAST = COMMUNITY_VIEWS.length - 1
const spring = (x: Animated.Value, toValue: number) => Animated.spring(x, { toValue, useNativeDriver: false, speed: 24, bounciness: 4 }).start()

export function CommunitySwitch({ value, onChange, unreadChat }: { value: CommunityView; onChange: (v: CommunityView) => void; unreadChat?: boolean }) {
  const [width, setWidth] = useState(0)
  const [x] = useState(() => new Animated.Value(0))
  const [dragIndex, setDragIndex] = useState<number | null>(null)
  const segment = width > 0 ? (width - PAD * 2) / COMMUNITY_VIEWS.length : 0
  const index = Math.max(0, COMMUNITY_VIEWS.findIndex((v) => v.key === value))

  // 처음 크기를 잴 때(또는 화면 폭이 바뀔 때)는 바로 그 자리에, 칸이 바뀔 때만 미끄러지게
  const placed = useRef(0)
  useEffect(() => {
    if (segment <= 0) return
    if (placed.current !== segment) x.setValue(index * segment)
    else spring(x, index * segment)
    placed.current = segment
  }, [index, segment, x])

  // 미는 동안에는 index·segment·onChange가 바뀌지 않으므로(손잡이 위치만 바뀜) 같은 응답기가 유지된다
  const pan = useMemo(() => {
    const clamp = (dx: number) => Math.min(Math.max(index * segment + dx, 0), segment * LAST)
    return PanResponder.create({
      // 가로로 조금이라도 밀면 이 버튼이 잡는다(세로 스크롤은 그대로)
      onMoveShouldSetPanResponder: (_e, g) => segment > 0 && Math.abs(g.dx) > 6 && Math.abs(g.dx) > Math.abs(g.dy),
      onPanResponderGrant: () => x.stopAnimation(),
      onPanResponderMove: (_e, g) => {
        const pos = clamp(g.dx)
        x.setValue(pos)
        setDragIndex(Math.round(pos / segment))
      },
      onPanResponderRelease: (_e, g) => {
        setDragIndex(null)
        const next = Math.round(clamp(g.dx) / segment)
        spring(x, next * segment)
        if (next !== index) onChange(COMMUNITY_VIEWS[next]!.key)
      },
      onPanResponderTerminate: () => {
        setDragIndex(null)
        spring(x, index * segment)
      },
    })
  }, [index, segment, onChange, x])

  const shown = dragIndex ?? index
  return (
    <View
      onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
      style={{ height: HEIGHT, borderRadius: HEIGHT / 2, backgroundColor: color.bgSubtle, padding: PAD, flexDirection: "row" }}
      {...pan.panHandlers}
    >
      {segment > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={{ position: "absolute", top: PAD, left: PAD, width: segment, height: HEIGHT - PAD * 2, borderRadius: (HEIGHT - PAD * 2) / 2, backgroundColor: color.text, transform: [{ translateX: x }] }}
        />
      ) : null}
      {COMMUNITY_VIEWS.map((v, i) => {
        const on = i === shown
        return (
          <Pressable
            key={v.key}
            onPress={() => onChange(v.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: v.key === value }}
            style={{ flex: 1, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 4 }}
          >
            <Txt variant="small" style={{ color: on ? color.bg : color.textSecondary, fontWeight: on ? "700" : "500" }}>
              {v.label}
            </Txt>
            {v.key === "chat" && unreadChat ? <View accessibilityLabel="안 읽은 메시지" style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: on ? color.bg : color.text }} /> : null}
          </Pressable>
        )
      })}
    </View>
  )
}

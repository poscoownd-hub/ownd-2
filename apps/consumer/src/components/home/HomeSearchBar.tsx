// 홈 검색창: 화면에서 가장 강렬한 색(코발트)은 여기에만 쓴다.
// 모션은 주변이 아니라 검색창 안에서만 일어난다.
//  - 비어 있을 때: 종목 단어가 창 안에서 위로 굴러 바뀐다("풋살 → 테니스 → …")
//  - 주기적으로 빛줄기가 창을 가로질러 지나간다
//  - 포커스: 창이 그림자에서 떠오르며 살짝 커진다(포스터식 각진 그림자)
//  - 입력 중: 화살표가 앞으로 툭툭 민다 / 전송: 화살표가 날아갔다 돌아온다
//  - 검색 중: 창 아래 가장자리에 진행 줄이 흐른다
// 기기의 "동작 줄이기"가 켜져 있으면 반복 모션은 끄고 상태 변화만 보여준다.
import { useEffect, useState } from "react"
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, TextInput, View, type LayoutChangeEvent } from "react-native"
import { ArrowRight, Search, X } from "lucide-react-native"
import { Icon, fontFamily } from "@ownd/ui"
import { displayFont, home } from "./theme"

const WORDS = ["풋살", "테니스", "배드민턴", "클라이밍", "수영", "농구"]
const native = Platform.OS !== "web"

function useReduceMotion() {
  const [reduce, setReduce] = useState(false)
  useEffect(() => {
    let alive = true
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => alive && setReduce(v))
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce)
    return () => {
      alive = false
      sub.remove()
    }
  }, [])
  return reduce
}

export function HomeSearchBar({ busy, onSubmit }: { busy: boolean; onSubmit: (text: string) => void }) {
  const reduce = useReduceMotion()
  const [text, setText] = useState("")
  const [focused, setFocused] = useState(false)
  const [wordIdx, setWordIdx] = useState(0)
  const [barW, setBarW] = useState(320)
  const hasText = text.trim().length > 0

  // 애니메이션 값은 한 번만 만들어 유지한다(렌더 중 ref 읽기 대신 지연 초기화 상태)
  const [roll] = useState(() => new Animated.Value(0))
  const [shine] = useState(() => new Animated.Value(0))
  const [lift] = useState(() => new Animated.Value(0))
  const [nudge] = useState(() => new Animated.Value(0))
  const [fly] = useState(() => new Animated.Value(0))
  const [progress] = useState(() => new Animated.Value(0))

  // 종목 단어 굴리기(입력 전에만)
  useEffect(() => {
    if (reduce || text) return
    const id = setInterval(() => {
      Animated.timing(roll, { toValue: 1, duration: 240, easing: Easing.in(Easing.quad), useNativeDriver: native }).start(() => {
        setWordIdx((i) => (i + 1) % WORDS.length)
        roll.setValue(-1)
        Animated.timing(roll, { toValue: 0, duration: 380, easing: Easing.out(Easing.back(1.8)), useNativeDriver: native }).start()
      })
    }, 2200)
    return () => clearInterval(id)
  }, [reduce, text, roll])

  // 빛줄기
  useEffect(() => {
    if (reduce) return
    const loop = Animated.loop(
      Animated.sequence([Animated.timing(shine, { toValue: 1, duration: 950, easing: Easing.inOut(Easing.cubic), useNativeDriver: native }), Animated.delay(2600)]),
    )
    loop.start()
    return () => loop.stop()
  }, [reduce, shine])

  // 포커스: 그림자에서 떠오름
  useEffect(() => {
    Animated.spring(lift, { toValue: focused ? 1 : 0, friction: 6, tension: 140, useNativeDriver: native }).start()
  }, [focused, lift])

  // 입력 중 화살표 밀기
  useEffect(() => {
    if (reduce || !hasText || busy) {
      nudge.setValue(0)
      return
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(nudge, { toValue: 1, duration: 260, easing: Easing.out(Easing.quad), useNativeDriver: native }),
        Animated.timing(nudge, { toValue: 0, duration: 380, easing: Easing.in(Easing.quad), useNativeDriver: native }),
        Animated.delay(700),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [reduce, hasText, busy, nudge])

  // 검색 중 진행 줄
  useEffect(() => {
    if (!busy) {
      progress.setValue(0)
      return
    }
    const loop = Animated.loop(Animated.timing(progress, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.quad), useNativeDriver: native }))
    loop.start()
    return () => loop.stop()
  }, [busy, progress])

  const send = () => {
    const q = text.trim()
    if (!q || busy) return
    if (!reduce) {
      fly.setValue(0)
      Animated.sequence([
        Animated.timing(fly, { toValue: 1, duration: 220, easing: Easing.in(Easing.cubic), useNativeDriver: native }),
        Animated.timing(fly, { toValue: 2, duration: 0, useNativeDriver: native }),
        Animated.timing(fly, { toValue: 3, duration: 260, easing: Easing.out(Easing.cubic), useNativeDriver: native }),
      ]).start(() => fly.setValue(0))
    }
    onSubmit(q)
  }

  const liftT = lift.interpolate({ inputRange: [0, 1], outputRange: [0, -5] })
  const liftS = lift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.025] })
  const wordY = roll.interpolate({ inputRange: [-1, 0, 1], outputRange: [24, 0, -24] })
  const wordO = roll.interpolate({ inputRange: [-1, 0, 1], outputRange: [0, 1, 0] })
  const shineX = shine.interpolate({ inputRange: [0, 1], outputRange: [-90, barW + 90] })
  const arrowX = Animated.add(
    nudge.interpolate({ inputRange: [0, 1], outputRange: [0, 5] }),
    fly.interpolate({ inputRange: [0, 1, 2, 3], outputRange: [0, 34, -34, 0] }),
  )
  const arrowO = fly.interpolate({ inputRange: [0, 1, 2, 3], outputRange: [1, 0, 0, 1] })
  const progressX = progress.interpolate({ inputRange: [0, 1], outputRange: [-barW * 0.4, barW] })

  return (
    <View style={{ paddingRight: 6, paddingBottom: 6 }}>
      {/* 각진 그림자(고정) */}
      <View pointerEvents="none" style={{ position: "absolute", left: 6, top: 6, right: 0, bottom: 0, borderRadius: 18, backgroundColor: home.ink }} />
      <Animated.View
        onLayout={(e: LayoutChangeEvent) => setBarW(e.nativeEvent.layout.width)}
        style={{
          transform: [{ translateX: liftT }, { translateY: liftT }, { scale: liftS }],
          flexDirection: "row",
          alignItems: "center",
          minHeight: 68,
          paddingLeft: 18,
          paddingRight: 8,
          gap: 10,
          borderRadius: 18,
          borderWidth: 2,
          borderColor: home.ink,
          backgroundColor: focused ? home.cobaltDeep : home.cobalt,
          overflow: "hidden",
        }}
      >
        {/* 빛줄기 */}
        <Animated.View
          pointerEvents="none"
          style={{ position: "absolute", top: -30, bottom: -30, width: 42, backgroundColor: "rgba(255,255,255,0.22)", transform: [{ translateX: shineX }, { rotate: "18deg" }] }}
        />
        <Icon as={Search} size={22} color={home.white} strokeWidth={2.6} />
        <View style={{ flex: 1, minWidth: 0, justifyContent: "center" }}>
          {!text ? (
            <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, flexDirection: "row", alignItems: "center", overflow: "hidden", height: 30 }}>
              <Animated.Text
                numberOfLines={1}
                style={{ fontFamily: displayFont, fontSize: 18, fontWeight: "900", color: home.white, transform: [{ translateY: reduce ? 0 : wordY }], opacity: reduce ? 1 : wordO }}
              >
                {WORDS[wordIdx]}
              </Animated.Text>
              <Animated.Text numberOfLines={1} style={{ fontFamily, marginLeft: 5, fontSize: 17, fontWeight: "600", color: "rgba(255,255,255,0.78)" }}>
                할 곳, 바로 찾기
              </Animated.Text>
            </View>
          ) : null}
          <TextInput
            value={text}
            onChangeText={setText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onSubmitEditing={send}
            returnKeyType="search"
            accessibilityLabel="검색어"
            accessibilityHint="운동 종목이나 원하는 조건을 입력해요"
            selectionColor={home.white}
            cursorColor={home.white}
            style={[{ fontFamily, fontSize: 18, fontWeight: "800", color: home.white, paddingVertical: 16 }, Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null]}
          />
        </View>
        {text ? (
          <Pressable accessibilityRole="button" accessibilityLabel="검색어 지우기" onPress={() => setText("")} hitSlop={8} style={{ width: 32, height: 44, alignItems: "center", justifyContent: "center" }}>
            <Icon as={X} size={18} color="rgba(255,255,255,0.85)" strokeWidth={2.4} />
          </Pressable>
        ) : null}
        <Pressable
          onPress={send}
          disabled={busy || !hasText}
          accessibilityRole="button"
          accessibilityLabel="검색"
          accessibilityState={{ disabled: busy || !hasText, busy }}
          style={({ pressed }) => ({ width: 52, height: 52, borderRadius: 14, alignItems: "center", justifyContent: "center", overflow: "hidden", backgroundColor: pressed ? home.cobaltSoft : home.white, opacity: hasText || busy ? 1 : 0.55 })}
        >
          <Animated.View style={{ transform: [{ translateX: arrowX }], opacity: arrowO }}>
            <Icon as={ArrowRight} size={26} color={home.cobalt} strokeWidth={3} />
          </Animated.View>
        </Pressable>
        {/* 검색 중 진행 줄 */}
        {busy ? (
          <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 4, overflow: "hidden", backgroundColor: "rgba(255,255,255,0.18)" }}>
            <Animated.View style={{ width: "40%", height: 4, backgroundColor: home.white, transform: [{ translateX: progressX }] }} />
          </View>
        ) : null}
      </Animated.View>
    </View>
  )
}

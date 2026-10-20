// 바텀시트·토스트·상태 블록(로딩/빈/오류/배너)
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { ActivityIndicator, Animated, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { X, type LucideIcon } from "lucide-react-native"
import { Button } from "./controls"
import { Icon, Row, Touchable, Txt } from "./primitives"
import { color, KEYBOARD_AVOID, NOTION_COLORS, PAGE_PADDING, radius, space, type NotionColor } from "./tokens"

/** 아래에서 올라오는 시트. 노션 모바일의 "..." 메뉴·편집 패널과 같은 모양 */
export function Sheet({ visible, onClose, title, children, footer }: { visible: boolean; onClose: () => void; title?: string; children: ReactNode; footer?: ReactNode }) {
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={KEYBOARD_AVOID} style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: color.overlay }} onPress={onClose} accessibilityLabel="닫기" />
        <View style={{ maxHeight: "88%", backgroundColor: color.bg, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, paddingBottom: Math.max(insets.bottom, space.md) }}>
          <View style={{ alignItems: "center", paddingTop: space.sm }}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: color.borderStrong }} />
          </View>
          <Row justify="space-between" style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.sm, paddingBottom: space.xs }}>
            <Txt variant="h3" style={{ flex: 1 }}>
              {title ?? ""}
            </Txt>
            <Touchable onPress={onClose} accessibilityLabel="닫기" style={{ padding: space.xs, borderRadius: radius.control }}>
              <Icon as={X} size={20} />
            </Touchable>
          </Row>
          <ScrollView contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.sm, paddingBottom: space.lg }} keyboardShouldPersistTaps="handled">
            {children}
          </ScrollView>
          {footer ? <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: color.border }}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  )
}

// ── 토스트 ─────────────────────────────────────────────
const ToastCtx = createContext<(msg: string) => void>(() => {})
export function useToast() {
  return useContext(ToastCtx)
}
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<string | null>(null)
  const opacity = useRef(new Animated.Value(0)).current
  const insets = useSafeAreaInsets()
  const show = useCallback((m: string) => setMsg(m), [])
  useEffect(() => {
    if (!msg) return
    Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: Platform.OS !== "web" }).start()
    const t = setTimeout(() => {
      Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: Platform.OS !== "web" }).start(() => setMsg(null))
    }, 2600)
    return () => clearTimeout(t)
  }, [msg, opacity])
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg ? (
        <Animated.View style={{ pointerEvents: "none", position: "absolute", left: PAGE_PADDING, right: PAGE_PADDING, bottom: insets.bottom + 72, opacity, alignItems: "center" }}>
          <View style={{ backgroundColor: "#2F2F2F", borderRadius: radius.card, paddingHorizontal: space.lg, paddingVertical: space.sm + 2, maxWidth: 420 }}>
            <Txt variant="small" color="#FFFFFF">
              {msg}
            </Txt>
          </View>
        </Animated.View>
      ) : null}
    </ToastCtx.Provider>
  )
}

// ── 상태 블록 ──────────────────────────────────────────
export function LoadingState({ label = "불러오는 중" }: { label?: string }) {
  return (
    <Row gap={space.sm} style={{ paddingVertical: space.xxl, justifyContent: "center" }}>
      <ActivityIndicator size="small" color={color.textTertiary} />
      <Txt variant="small" tone="tertiary">
        {label}
      </Txt>
    </Row>
  )
}

export function EmptyState({ emoji = "🗂️", title, description, action }: { emoji?: string; title: string; description?: string; action?: { label: string; onPress: () => void } }) {
  return (
    <View style={{ alignItems: "flex-start", paddingVertical: space.xl, gap: space.xs }}>
      <Txt style={{ fontSize: 28, lineHeight: 34 }}>{emoji}</Txt>
      <Txt variant="bodyStrong">{title}</Txt>
      {description ? (
        <Txt variant="small" tone="secondary">
          {description}
        </Txt>
      ) : null}
      {action ? <Button kind="secondary" size="sm" label={action.label} onPress={action.onPress} style={{ marginTop: space.sm }} /> : null}
    </View>
  )
}

export function ErrorState({ message, onRetry, offline }: { message: string; onRetry?: () => void; offline?: boolean }) {
  return (
    <View style={{ paddingVertical: space.md }}>
      <View style={{ flexDirection: "row", gap: space.sm, padding: space.md, borderRadius: radius.block, backgroundColor: NOTION_COLORS.red.bg }}>
        <Txt style={{ fontSize: 18 }}>{offline ? "📡" : "⚠️"}</Txt>
        <View style={{ flex: 1, gap: space.xs }}>
          <Txt variant="smallStrong">{offline ? "서버에 연결할 수 없어요" : "문제가 생겼어요"}</Txt>
          <Txt variant="small" tone="secondary">
            {message}
          </Txt>
          {onRetry ? <Button kind="secondary" size="sm" label="다시 시도" onPress={onRetry} style={{ marginTop: space.xs }} /> : null}
        </View>
      </View>
    </View>
  )
}

/** 화면 맨 위 얇은 띠. 테스트 결제·개발용 판단·오프라인 등 '실제가 아님'을 알릴 때 */
export function Banner({ tone = "yellow", icon, text }: { tone?: NotionColor; icon?: LucideIcon; text: string }) {
  const c = NOTION_COLORS[tone]
  return (
    <Row gap={space.xs + 2} style={{ backgroundColor: c.bg, paddingHorizontal: PAGE_PADDING, paddingVertical: space.xs + 2 }}>
      {icon ? <Icon as={icon} size={14} color={c.text} /> : null}
      <Txt variant="caption" color={c.text} style={{ flex: 1, fontWeight: "500" }}>
        {text}
      </Txt>
    </Row>
  )
}

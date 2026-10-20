import type { ReactNode } from "react"
import { KeyboardAvoidingView, RefreshControl, ScrollView, View, type StyleProp, type ViewStyle } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import type { LucideIcon } from "lucide-react-native"
import { Icon, Row, Touchable, Txt } from "./primitives"
import { color, HIT, KEYBOARD_AVOID, PAGE_PADDING, radius, space } from "./tokens"

/**
 * 한 화면 = 노션 한 페이지. 흰 배경 + 좌우 20 패딩 + 세로 스크롤.
 * header는 스크롤 밖 상단 고정 바(뒤로가기·제목·우측 액션), children은 페이지 본문.
 */
export function Screen({
  children,
  header,
  footer,
  scroll = true,
  refreshing,
  onRefresh,
  contentStyle,
}: {
  children: ReactNode
  header?: ReactNode
  footer?: ReactNode
  scroll?: boolean
  refreshing?: boolean
  onRefresh?: () => void
  contentStyle?: StyleProp<ViewStyle>
}) {
  const insets = useSafeAreaInsets()
  const body = scroll ? (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={[{ paddingHorizontal: PAGE_PADDING, paddingTop: space.lg, paddingBottom: space.xxxl * 2 }, contentStyle]}
      keyboardShouldPersistTaps="handled"
      refreshControl={onRefresh ? <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} /> : undefined}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[{ flex: 1, paddingHorizontal: PAGE_PADDING }, contentStyle]}>{children}</View>
  )
  return (
    <View style={{ flex: 1, backgroundColor: color.bg, paddingTop: header ? 0 : insets.top }}>
      {header}
      {/* 키보드가 본문·하단 버튼을 가리지 않게(Android edge-to-edge에서는 창이 줄어들지 않는다) */}
      <KeyboardAvoidingView behavior={KEYBOARD_AVOID} style={{ flex: 1 }}>
        {body}
        {footer ? <View style={{ paddingBottom: Math.max(insets.bottom, space.md), borderTopWidth: 1, borderTopColor: color.border, backgroundColor: color.bg }}>{footer}</View> : null}
      </KeyboardAvoidingView>
    </View>
  )
}

/** 상단 바: 노션 모바일처럼 얇고 흰 배경, 하단 1px 선 */
export function TopBar({
  title,
  onBack,
  backIcon,
  right,
  left,
}: {
  title?: string
  onBack?: () => void
  backIcon?: LucideIcon
  right?: ReactNode
  left?: ReactNode
}) {
  const insets = useSafeAreaInsets()
  return (
    <View style={{ paddingTop: insets.top, backgroundColor: color.bg, borderBottomWidth: 1, borderBottomColor: color.border }}>
      <Row style={{ height: 48, paddingHorizontal: space.sm }} justify="space-between">
        <Row gap={space.xs} style={{ flex: 1 }}>
          {onBack && backIcon ? (
            <Touchable onPress={onBack} accessibilityLabel="뒤로" style={{ width: HIT, height: HIT, alignItems: "center", justifyContent: "center", borderRadius: radius.control }}>
              <Icon as={backIcon} size={22} tone="default" />
            </Touchable>
          ) : (
            left ?? <View style={{ width: space.sm }} />
          )}
          {title ? (
            <Txt variant="smallStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
              {title}
            </Txt>
          ) : null}
        </Row>
        <Row gap={space.xxs}>{right}</Row>
      </Row>
    </View>
  )
}

/**
 * 페이지 머리: (선택) 이모지 아이콘 → 큰 제목 → 설명.
 * 노션 페이지 상단과 같은 위계.
 */
export function PageHeader({ emoji, title, description, meta }: { emoji?: string; title: string; description?: string; meta?: ReactNode }) {
  return (
    <View style={{ marginBottom: space.xl }}>
      {emoji ? <Txt style={{ fontSize: 40, lineHeight: 48, marginBottom: space.sm }}>{emoji}</Txt> : null}
      <Txt variant="pageTitle">{title}</Txt>
      {description ? (
        <Txt variant="small" tone="secondary" style={{ marginTop: space.xs }}>
          {description}
        </Txt>
      ) : null}
      {meta ? <View style={{ marginTop: space.md }}>{meta}</View> : null}
    </View>
  )
}

/** 섹션 = 제목 블록 + 내용. 오른쪽 액션(텍스트 링크) 선택 */
export function Section({
  title,
  caption,
  action,
  children,
  style,
}: {
  title?: string
  caption?: string
  action?: { label: string; onPress: () => void }
  children: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  return (
    <View style={[{ marginBottom: space.xxl }, style]}>
      {title ? (
        <Row justify="space-between" align="flex-end" style={{ marginBottom: caption ? space.xxs : space.sm }}>
          <Txt variant="h3" style={{ flexShrink: 1 }}>
            {title}
          </Txt>
          {action ? (
            <Touchable onPress={action.onPress} style={{ paddingVertical: space.xs, paddingHorizontal: space.xs, borderRadius: radius.block }}>
              <Txt variant="small" tone="secondary">
                {action.label}
              </Txt>
            </Touchable>
          ) : null}
        </Row>
      ) : null}
      {caption ? (
        <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.sm }}>
          {caption}
        </Txt>
      ) : null}
      {children}
    </View>
  )
}

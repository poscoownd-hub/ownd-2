// 입력·버튼·뷰 전환(노션 데이터베이스 뷰 탭)
import type { ReactNode } from "react"
import { ActivityIndicator, Pressable, ScrollView, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from "react-native"
import { Check, type LucideIcon } from "lucide-react-native"
import { Icon, Row, Touchable, Txt, useFontFamily } from "./primitives"
import { color, fontFamily, HIT, radius, space, type } from "./tokens"

type ButtonKind = "primary" | "secondary" | "ghost" | "danger"
export function Button({
  label,
  onPress,
  kind = "primary",
  icon,
  busy,
  disabled,
  full,
  size = "md",
  style,
}: {
  label: string
  onPress: () => void
  kind?: ButtonKind
  icon?: LucideIcon
  busy?: boolean
  disabled?: boolean
  full?: boolean
  size?: "sm" | "md"
  style?: StyleProp<ViewStyle>
}) {
  const off = disabled || busy
  const palette: Record<ButtonKind, { bg: string; pressed: string; fg: string; border: string }> = {
    primary: { bg: color.accent, pressed: color.accentPressed, fg: color.onAccent, border: color.accent },
    secondary: { bg: color.bg, pressed: color.bgHover, fg: color.text, border: color.borderStrong },
    ghost: { bg: "transparent", pressed: color.bgHover, fg: color.textSecondary, border: "transparent" },
    danger: { bg: color.bg, pressed: color.dangerSoft, fg: color.danger, border: color.accentBorder },
  }
  const p = palette[kind]
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      style={({ pressed }) => [
        {
          minHeight: size === "sm" ? 32 : HIT,
          paddingHorizontal: size === "sm" ? space.sm + 2 : space.lg,
          borderRadius: radius.control,
          borderWidth: 1,
          borderColor: p.border,
          backgroundColor: pressed ? p.pressed : p.bg,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: space.xs + 2,
          opacity: off ? 0.45 : 1,
          alignSelf: full ? "stretch" : "flex-start",
        },
        style,
      ]}
    >
      {busy ? <ActivityIndicator size="small" color={p.fg} /> : icon ? <Icon as={icon} size={size === "sm" ? 15 : 17} color={p.fg} /> : null}
      <Txt variant={size === "sm" ? "small" : "smallStrong"} color={p.fg} style={{ fontWeight: "500" }}>
        {label}
      </Txt>
    </Pressable>
  )
}

export function IconButton({ icon, onPress, label, badge }: { icon: LucideIcon; onPress: () => void; label: string; badge?: number }) {
  return (
    <Touchable onPress={onPress} accessibilityLabel={label} accessibilityRole="button" style={{ width: HIT, height: HIT, borderRadius: radius.control, alignItems: "center", justifyContent: "center" }}>
      <Icon as={icon} size={20} tone="default" />
      {badge ? (
        <View style={{ position: "absolute", top: 8, right: 8, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: color.danger, alignItems: "center", justifyContent: "center", paddingHorizontal: 3 }}>
          <Txt variant="caption" color="#fff" style={{ fontSize: 10, lineHeight: 12, fontWeight: "600" }}>
            {badge > 99 ? "99+" : badge}
          </Txt>
        </View>
      ) : null}
    </Touchable>
  )
}

export function TextField({ label, hint, error, multiline, style, ...rest }: TextInputProps & { label?: string; hint?: string; error?: string }) {
  const appFontFamily = useFontFamily()
  return (
    <View style={{ gap: space.xs, marginBottom: space.md }}>
      {label ? (
        <Txt variant="small" tone="secondary">
          {label}
        </Txt>
      ) : null}
      <TextInput
        placeholderTextColor={color.textTertiary}
        multiline={multiline}
        {...rest}
        style={[
          {
            fontFamily: appFontFamily ?? fontFamily,
            ...type.body,
            color: color.text,
            minHeight: multiline ? 96 : HIT,
            paddingHorizontal: space.md,
            paddingVertical: space.sm + 2,
            borderRadius: radius.control,
            borderWidth: 1,
            borderColor: error ? color.danger : color.borderStrong,
            backgroundColor: color.bg,
            textAlignVertical: multiline ? "top" : "center",
          },
          style,
        ]}
      />
      {error ? (
        <Txt variant="caption" tone="danger">
          {error}
        </Txt>
      ) : hint ? (
        <Txt variant="caption" tone="tertiary">
          {hint}
        </Txt>
      ) : null}
    </View>
  )
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <Touchable onPress={() => onChange(!checked)} accessibilityRole="checkbox" accessibilityState={{ checked }} style={{ borderRadius: radius.block, paddingVertical: space.xs + 2 }}>
      <Row gap={space.sm}>
        <View style={{ width: 18, height: 18, borderRadius: 3, borderWidth: 1.5, borderColor: checked ? color.accent : color.textTertiary, backgroundColor: checked ? color.accent : "transparent", alignItems: "center", justifyContent: "center" }}>
          {checked ? <Check size={13} color="#fff" strokeWidth={3} /> : null}
        </View>
        <Txt variant="body">{label}</Txt>
      </Row>
    </Touchable>
  )
}

/**
 * 노션 데이터베이스 뷰 탭(표·보드·캘린더 등). 같은 데이터를 다른 모양으로 볼 때만 쓴다
 * — 다른 데이터를 같은 탭바에 섞지 않는다(중복 화면 방지 원칙).
 */
export function ViewTabs<T extends string>({ views, value, onChange }: { views: Array<{ key: T; label: string; icon?: LucideIcon; count?: number }>; value: T; onChange: (v: T) => void }) {
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: color.border, marginBottom: space.md }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.lg }}>
        {views.map((v) => {
          const on = v.key === value
          return (
            <Pressable key={v.key} onPress={() => onChange(v.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={{ paddingVertical: space.sm + 2, borderBottomWidth: 2, borderBottomColor: on ? color.text : "transparent", marginBottom: -1 }}>
              <Row gap={space.xs + 2}>
                {v.icon ? <Icon as={v.icon} size={15} tone={on ? "default" : "tertiary"} /> : null}
                <Txt variant="small" tone={on ? "default" : "secondary"} style={{ fontWeight: on ? "600" : "400" }}>
                  {v.label}
                </Txt>
                {v.count !== undefined ? (
                  <Txt variant="caption" tone="tertiary">
                    {v.count}
                  </Txt>
                ) : null}
              </Row>
            </Pressable>
          )
        })}
      </ScrollView>
    </View>
  )
}

/** 필터/선택 칩(노션 필터 버튼 모양). 선택되면 파란 글자 + 연한 파란 면 */
export function Chip({ label, selected, onPress, icon, onRemove }: { label: string; selected?: boolean; onPress?: () => void; icon?: LucideIcon; onRemove?: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!selected }}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: space.xs,
        minHeight: 32,
        paddingHorizontal: space.sm + 2,
        borderRadius: radius.round,
        borderWidth: 1,
        borderColor: selected ? color.accentBorder : color.borderStrong,
        backgroundColor: selected ? color.accentSoft : pressed ? color.bgHover : color.bg,
      })}
    >
      {icon ? <Icon as={icon} size={14} color={selected ? color.accent : color.textSecondary} /> : null}
      <Txt variant="small" color={selected ? color.accent : color.text}>
        {label}
      </Txt>
      {onRemove ? (
        <Pressable onPress={onRemove} hitSlop={10} accessibilityLabel={`${label} 조건 삭제`}>
          <Txt variant="small" tone="tertiary">
            ✕
          </Txt>
        </Pressable>
      ) : null}
    </Pressable>
  )
}

/** 여러 선택지 중 하나(설정·폼 안에서만). 바텀시트 대신 짧은 목록일 때 */
export function OptionList<T extends string>({ options, value, onChange }: { options: Array<{ value: T; label: string; description?: string }>; value: T | null; onChange: (v: T) => void }) {
  return (
    <View>
      {options.map((o) => (
        <Touchable key={o.value} onPress={() => onChange(o.value)} accessibilityRole="radio" accessibilityState={{ checked: o.value === value }} style={{ borderRadius: radius.block, paddingVertical: space.sm, paddingHorizontal: space.xs }}>
          <Row gap={space.sm}>
            <View style={{ flex: 1 }}>
              <Txt variant="body">{o.label}</Txt>
              {o.description ? (
                <Txt variant="caption" tone="tertiary">
                  {o.description}
                </Txt>
              ) : null}
            </View>
            {o.value === value ? <Check size={18} color={color.accent} strokeWidth={2} /> : null}
          </Row>
        </Touchable>
      ))}
    </View>
  )
}

export function FieldGroup({ children }: { children: ReactNode }) {
  return <View style={{ gap: space.xs }}>{children}</View>
}

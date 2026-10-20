import { createContext, useContext, type ReactNode } from "react"
import { Pressable, Text, View, type PressableProps, type StyleProp, type TextProps, type TextStyle, type ViewStyle } from "react-native"
import type { LucideIcon } from "lucide-react-native"
import { color, fontFamily, icon as iconToken, space, type, type TypeVariant } from "./tokens"

const FontFamilyContext = createContext<string | undefined>(undefined)

/** 앱이 명시적으로 활성화한 경우에만 하위 @ownd/ui 텍스트·입력에 글꼴을 적용한다. 기본은 기존 토큰 글꼴이다. */
export function FontFamilyProvider({ family, active = false, children }: { family?: string; active?: boolean; children: ReactNode }) {
  return <FontFamilyContext.Provider value={active ? family : undefined}>{children}</FontFamilyContext.Provider>
}

export function useFontFamily() {
  return useContext(FontFamilyContext)
}

type Tone = "default" | "secondary" | "tertiary" | "accent" | "danger" | "onAccent" | "disabled"
const toneColor: Record<Tone, string> = {
  default: color.text,
  secondary: color.textSecondary,
  tertiary: color.textTertiary,
  accent: color.accent,
  danger: color.danger,
  onAccent: color.onAccent,
  disabled: color.textDisabled,
}

export function FontText({ style, ...rest }: TextProps) {
  const appFontFamily = useFontFamily()
  return <Text {...rest} style={[{ fontFamily: appFontFamily ?? fontFamily }, style]} />
}

export interface TxtProps extends TextProps {
  variant?: TypeVariant
  tone?: Tone
  color?: string
  align?: TextStyle["textAlign"]
  children?: ReactNode
}
/** 모든 글자는 이 컴포넌트로 — 폰트·크기·색이 토큰에서만 나오게 한다 */
export function Txt({ variant = "body", tone = "default", color: c, align, style, ...rest }: TxtProps) {
  const appFontFamily = useFontFamily()
  return <Text {...rest} style={[{ fontFamily: appFontFamily ?? fontFamily, color: c ?? toneColor[tone], textAlign: align }, type[variant], style]} />
}

export interface IconProps {
  as: LucideIcon
  size?: number
  tone?: Tone
  color?: string
  strokeWidth?: number
}
/** 얇은 선 아이콘(노션 톤). 크기·두께 기본값 통일 */
export function Icon({ as: As, size = iconToken.size, tone = "secondary", color: c, strokeWidth = iconToken.stroke }: IconProps) {
  return <As size={size} color={c ?? toneColor[tone]} strokeWidth={strokeWidth} />
}

export function Divider({ inset = 0, style }: { inset?: number; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ height: 1, backgroundColor: color.border, marginLeft: inset }, style]} />
}

export function Gap({ size = space.md }: { size?: number }) {
  return <View style={{ height: size, width: size }} />
}

export function Row({ children, gap = space.sm, align = "center", justify, wrap, style }: {
  children: ReactNode
  gap?: number
  align?: ViewStyle["alignItems"]
  justify?: ViewStyle["justifyContent"]
  wrap?: boolean
  style?: StyleProp<ViewStyle>
}) {
  return <View style={[{ flexDirection: "row", alignItems: align, justifyContent: justify, gap, flexWrap: wrap ? "wrap" : "nowrap" }, style]}>{children}</View>
}

/** 노션식 눌림 피드백(배경이 살짝 회색). 모든 탭 가능한 블록의 기본 */
export function Touchable({ style, children, ...rest }: PressableProps & { style?: StyleProp<ViewStyle>; children?: ReactNode }) {
  return (
    <Pressable
      {...rest}
      style={({ pressed }) => [{ backgroundColor: pressed ? color.bgHover : "transparent" }, style]}
    >
      {children}
    </Pressable>
  )
}

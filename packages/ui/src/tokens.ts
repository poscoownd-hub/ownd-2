import { Platform } from "react-native"

export const color = {
  text: "#111111",
  textSecondary: "#666666",
  textTertiary: "#737373",
  textDisabled: "#AAAAAA",
  bg: "#FFFFFF",
  bgSubtle: "#F5F5F5",
  bgHover: "rgba(0, 0, 0, 0.05)",
  bgPressed: "rgba(0, 0, 0, 0.10)",
  border: "#E8E8E8",
  borderStrong: "#CCCCCC",
  accent: "#111111",
  accentPressed: "#333333",
  accentSoft: "#EEEEEE",
  accentBorder: "#888888",
  onAccent: "#FFFFFF",
  danger: "#111111",
  dangerSoft: "#E5E5E5",
  overlay: "rgba(0, 0, 0, 0.5)",
} as const

// 기존 의미 키는 유지하고, 상태 구분에는 문구와 아이콘을 함께 쓴다.
export const NOTION_COLORS = {
  default: { text: "#333333", bg: "#EEEEEE", dot: "#777777" },
  gray: { text: "#666666", bg: "#F2F2F2", dot: "#888888" },
  brown: { text: "#444444", bg: "#ECECEC", dot: "#666666" },
  orange: { text: "#333333", bg: "#E8E8E8", dot: "#555555" },
  yellow: { text: "#333333", bg: "#EEEEEE", dot: "#555555" },
  green: { text: "#222222", bg: "#EAEAEA", dot: "#333333" },
  blue: { text: "#222222", bg: "#EEEEEE", dot: "#444444" },
  purple: { text: "#333333", bg: "#ECECEC", dot: "#555555" },
  pink: { text: "#444444", bg: "#F0F0F0", dot: "#666666" },
  red: { text: "#111111", bg: "#DDDDDD", dot: "#111111" },
} as const
export type NotionColor = keyof typeof NOTION_COLORS

/** 두 앱에서 공유하는 Noonnu Basic Gothic 서체 */
export const fontFamily = "NoonnuBasicGothicRegular"

/** 타입 스케일 (모바일 노션 기준) */
export const type = {
  pageTitle: { fontSize: 28, lineHeight: 34, fontWeight: "700" as const, letterSpacing: -0.4 },
  h1: { fontSize: 24, lineHeight: 30, fontWeight: "700" as const, letterSpacing: -0.3 },
  h2: { fontSize: 20, lineHeight: 26, fontWeight: "600" as const, letterSpacing: -0.2 },
  h3: { fontSize: 17, lineHeight: 23, fontWeight: "600" as const },
  body: { fontSize: 16, lineHeight: 24, fontWeight: "400" as const },
  bodyStrong: { fontSize: 16, lineHeight: 24, fontWeight: "600" as const },
  small: { fontSize: 14, lineHeight: 20, fontWeight: "400" as const },
  smallStrong: { fontSize: 14, lineHeight: 20, fontWeight: "500" as const },
  caption: { fontSize: 12, lineHeight: 16, fontWeight: "400" as const },
  label: { fontSize: 12, lineHeight: 16, fontWeight: "500" as const, letterSpacing: 0.2 },
  metric: { fontSize: 26, lineHeight: 32, fontWeight: "600" as const, letterSpacing: -0.4 },
} as const
export type TypeVariant = keyof typeof type

/** 4pt 그리드 */
export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const
/** 노션은 각이 거의 없다: 블록 3, 버튼·입력 6, 시트 12 */
export const radius = { tag: 3, block: 4, control: 6, card: 8, sheet: 12, round: 999 } as const

/** 화면 좌우 여백(노션 모바일 페이지 패딩) */
export const PAGE_PADDING = 20
/** 최소 터치 영역 */
export const HIT = 44
/** 아이콘 기본값: 얇은 선 */
export const icon = { size: 18, sizeSmall: 16, sizeLarge: 22, stroke: 1.6 } as const

/**
 * 키보드 회피 방식(Screen·Sheet 공용). 두 앱은 Android edge-to-edge(targetSdk 36)라 windowSoftInputMode=adjustResize로
 * 창이 줄어들지 않는다 → iOS·Android 모두 padding. KeyboardAvoidingView는 실제로 겹친 높이만 채우므로 창이 이미 줄어든 기기에서도 이중 적용되지 않는다.
 */
export const KEYBOARD_AVOID: "padding" | undefined = Platform.OS === "web" ? undefined : "padding"

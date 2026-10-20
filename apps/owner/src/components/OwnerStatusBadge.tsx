import { AlertCircle, Check, Clock3, Minus, type LucideIcon } from "lucide-react-native"
import { Icon, Txt, space } from "@ownd/ui"
import { View } from "react-native"

export type OwnerTone = "success" | "info" | "warning" | "danger" | "neutral"

const STYLE: Record<OwnerTone, { icon: LucideIcon; foreground: string; background: string; border: string }> = {
  success: { icon: Check, foreground: "#18794E", background: "#EFF8F2", border: "#CBE8D5" },
  info: { icon: Check, foreground: "#246FC1", background: "#EFF6FD", border: "#CFE2F8" },
  warning: { icon: Clock3, foreground: "#956300", background: "#FFF7E8", border: "#F0DDAF" },
  danger: { icon: AlertCircle, foreground: "#BC3C3C", background: "#FFF1F0", border: "#F0CECB" },
  neutral: { icon: Minus, foreground: "#686868", background: "#F4F4F4", border: "#E3E3E3" },
}

/** 사장님 앱 상태 표시: 의미 색상 + 본문 크기의 작은 좌측 아이콘. */
export function OwnerStatusBadge({ label, tone = "neutral" }: { label: string; tone?: OwnerTone }) {
  const style = STYLE[tone]
  return (
    <View accessibilityRole="text" accessibilityLabel={label} style={{ flexDirection: "row", alignItems: "center", gap: space.xs, paddingHorizontal: space.xl, paddingVertical: space.md, borderWidth: 1, borderColor: style.border, borderRadius: 999, backgroundColor: style.background }}>
      <Icon as={style.icon} size={13} color={style.foreground} strokeWidth={2} />
      <Txt variant="caption" color={style.foreground} style={{ fontWeight: "600" }}>{label}</Txt>
    </View>
  )
}

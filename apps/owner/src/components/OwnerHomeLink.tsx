import type { ReactNode } from "react"
import { View } from "react-native"
import { Divider, Touchable, Txt, color, space } from "@ownd/ui"

export function OwnerHomeLink({ title, description, value, onPress, divider = true }: { title: string; description?: string; value?: ReactNode; onPress: () => void; divider?: boolean }) {
  return (
    <View>
      <Touchable onPress={onPress} accessibilityRole="button" style={{ minHeight: 64, paddingVertical: space.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space.md }}>
        <View style={{ flex: 1, gap: space.xxs }}>
          <Txt variant="smallStrong">{title}</Txt>
          {description ? <Txt variant="caption" tone="tertiary" numberOfLines={2}>{description}</Txt> : null}
        </View>
        {value ? <View style={{ alignItems: "flex-end" }}>{value}</View> : null}
      </Touchable>
      {divider ? <Divider style={{ backgroundColor: color.border }} /> : null}
    </View>
  )
}

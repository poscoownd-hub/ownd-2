// 날짜 가로 스트립: 요일 위, 날짜 숫자 아래. 선택은 노션 블루 칩 상태.
import { Pressable, ScrollView } from "react-native"
import { PAGE_PADDING, Txt, color, radius, space } from "@ownd/ui"
import { weekdayLabel } from "../lib/format"

export function DateStrip({ dates, value, onChange }: { dates: string[]; value: string; onChange: (d: string) => void }) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -PAGE_PADDING }} contentContainerStyle={{ gap: space.xs + 2, paddingHorizontal: PAGE_PADDING, paddingVertical: space.xs }}>
      {dates.map((d) => {
        const on = d === value
        return (
          <Pressable
            key={d}
            onPress={() => onChange(d)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${d} ${weekdayLabel(d)}요일`}
            style={({ pressed }) => ({
              minWidth: 48,
              minHeight: 48,
              paddingHorizontal: space.md,
              paddingVertical: space.xs,
              borderRadius: radius.control,
              borderWidth: 1,
              borderColor: on ? color.accentBorder : color.borderStrong,
              backgroundColor: on ? color.accentSoft : pressed ? color.bgHover : color.bg,
              alignItems: "center",
              justifyContent: "center",
            })}
          >
            <Txt variant="caption" color={on ? color.accent : color.textSecondary}>
              {weekdayLabel(d)}
            </Txt>
            <Txt variant="smallStrong" color={on ? color.accent : color.text} style={{ fontWeight: "600" }}>
              {Number(d.slice(8))}
            </Txt>
          </Pressable>
        )
      })}
    </ScrollView>
  )
}

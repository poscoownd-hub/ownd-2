// 별점 표시/입력. 노란색은 노션 9색(yellow)에서만 가져온다.
import { Pressable } from "react-native"
import { NOTION_COLORS, Row, Txt, color } from "@ownd/ui"

export function Stars({ value, size = 14 }: { value: number; size?: number }) {
  return (
    <Txt style={{ fontSize: size, lineHeight: size + 4, letterSpacing: 1 }} color={NOTION_COLORS.yellow.text} accessibilityLabel={`별점 ${value}점`}>
      {"★".repeat(value)}
      <Txt style={{ fontSize: size, lineHeight: size + 4 }} color={color.textDisabled}>
        {"★".repeat(Math.max(0, 5 - value))}
      </Txt>
    </Txt>
  )
}

export function StarInput({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <Row gap={2}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Pressable key={n} onPress={() => onChange(n)} accessibilityRole="button" accessibilityLabel={`${n}점`} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }}>
          <Txt style={{ fontSize: 30, lineHeight: 36 }} color={n <= value ? NOTION_COLORS.yellow.text : color.textDisabled}>
            ★
          </Txt>
        </Pressable>
      ))}
    </Row>
  )
}

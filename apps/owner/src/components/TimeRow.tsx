// 시간축 목록 행: 왼쪽 시각(고정 폭) · 가운데 제목/부제 · 오른쪽 상태 태그. 오늘 탭 '다음 예약'과 예약 탭 시간표가 같은 모양을 쓴다.
import type { ReactNode } from "react"
import { View } from "react-native"
import { ChevronRight } from "lucide-react-native"
import { Divider, Icon, Row, Touchable, Txt, radius, space } from "@ownd/ui"

export function TimeRow({ time, title, subtitle, right, onPress, divider = true, muted }: {
  time: string
  title?: string
  subtitle?: string
  right?: ReactNode
  onPress?: () => void
  divider?: boolean
  muted?: boolean
}) {
  const inner = (
    <Row gap={space.md} style={{ minHeight: 48, paddingVertical: space.sm }}>
      <Txt variant="smallStrong" tone={muted ? "tertiary" : "default"} style={{ width: 48 }}>
        {time}
      </Txt>
      <View style={{ flex: 1, gap: 2 }}>
        {title ? (
          <Txt variant="body" tone={muted ? "tertiary" : "default"} numberOfLines={1}>
            {title}
          </Txt>
        ) : null}
        {subtitle ? (
          <Txt variant="small" tone="secondary" numberOfLines={1}>
            {subtitle}
          </Txt>
        ) : null}
      </View>
      {right}
      {onPress ? <Icon as={ChevronRight} size={16} tone="tertiary" /> : null}
    </Row>
  )
  return (
    <View>
      {onPress ? (
        <Touchable onPress={onPress} accessibilityRole="button" style={{ borderRadius: radius.block, marginHorizontal: -space.sm, paddingHorizontal: space.sm }}>
          {inner}
        </Touchable>
      ) : (
        inner
      )}
      {divider ? <Divider /> : null}
    </View>
  )
}

/** 처리할 일 행: 이모지 · 제목/설명 · 건수 · 꺾쇠 */
export function TodoRow({ emoji, title, subtitle, count, onPress, divider = true }: { emoji: string; title: string; subtitle?: string; count: number; onPress: () => void; divider?: boolean }) {
  return (
    <View>
      <Touchable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title} ${count}건`} style={{ borderRadius: radius.block, marginHorizontal: -space.sm, paddingHorizontal: space.sm }}>
        <Row gap={space.md} style={{ minHeight: 52, paddingVertical: space.sm }}>
          <Txt style={{ fontSize: 20, lineHeight: 26, width: 26, textAlign: "center" }}>{emoji}</Txt>
          <View style={{ flex: 1, gap: 2 }}>
            <Txt variant="bodyStrong">{title}</Txt>
            {subtitle ? (
              <Txt variant="small" tone="secondary" numberOfLines={2}>
                {subtitle}
              </Txt>
            ) : null}
          </View>
          <Txt variant="bodyStrong" tone={count ? "default" : "tertiary"}>
            {count}
          </Txt>
          <Icon as={ChevronRight} size={16} tone="tertiary" />
        </Row>
      </Touchable>
      {divider ? <Divider /> : null}
    </View>
  )
}

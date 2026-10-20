// 노션 블록: 콜아웃·토글·속성(property)·태그(select)·목록 행(page link)·지표·아바타
import { useState, type ReactNode } from "react"
import { Image, View, type StyleProp, type ViewStyle } from "react-native"
import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react-native"
import { Icon, Row, Touchable, Txt } from "./primitives"
import { color, NOTION_COLORS, PAGE_PADDING, radius, space, type NotionColor } from "./tokens"

/** 콜아웃: 회색(또는 색) 면 + 이모지/아이콘 + 본문. 안내·경고·개발용 표시 */
export function Callout({
  emoji,
  icon,
  tone = "gray",
  title,
  children,
  action,
  style,
}: {
  emoji?: string
  icon?: LucideIcon
  tone?: NotionColor
  title?: string
  children?: ReactNode
  action?: ReactNode
  style?: StyleProp<ViewStyle>
}) {
  const c = NOTION_COLORS[tone]
  const bg = tone === "gray" || tone === "default" ? color.bgSubtle : c.bg
  return (
    <View style={[{ flexDirection: "row", gap: space.sm, padding: space.md, borderRadius: radius.block, backgroundColor: bg }, style]}>
      {emoji ? <Txt style={{ fontSize: 18, lineHeight: 22 }}>{emoji}</Txt> : icon ? <View style={{ paddingTop: 2 }}><Icon as={icon} size={18} color={c.text} /></View> : null}
      <View style={{ flex: 1, gap: space.xxs }}>
        {title ? <Txt variant="smallStrong">{title}</Txt> : null}
        {typeof children === "string" ? (
          <Txt variant="small" tone="secondary">
            {children}
          </Txt>
        ) : (
          children
        )}
        {action ? <View style={{ marginTop: space.sm }}>{action}</View> : null}
      </View>
    </View>
  )
}

/** 토글 블록: ▸ 제목, 눌러서 펼침 */
export function Toggle({ title, children, defaultOpen = false, right }: { title: string; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <View>
      <Touchable onPress={() => setOpen((v) => !v)} accessibilityRole="button" accessibilityState={{ expanded: open }} style={{ borderRadius: radius.block, paddingVertical: space.xs }}>
        <Row gap={space.xs}>
          <Icon as={open ? ChevronDown : ChevronRight} size={16} tone="secondary" />
          <Txt variant="bodyStrong" style={{ flex: 1 }}>
            {title}
          </Txt>
          {right}
        </Row>
      </Touchable>
      {open ? <View style={{ paddingLeft: space.xl, paddingTop: space.xs }}>{children}</View> : null}
    </View>
  )
}

/** 페이지 속성 한 줄: [아이콘 라벨] 값 — 노션 페이지 상단 속성표 */
export function Property({ icon, label, children, onPress }: { icon?: LucideIcon; label: string; children: ReactNode; onPress?: () => void }) {
  const content = (
    <Row align="flex-start" gap={space.sm} style={{ minHeight: 34, paddingVertical: space.xs + 2 }}>
      <Row gap={space.xs + 2} style={{ width: 112 }}>
        {icon ? <Icon as={icon} size={16} tone="tertiary" /> : null}
        <Txt variant="small" tone="secondary" numberOfLines={1} style={{ flexShrink: 1 }}>
          {label}
        </Txt>
      </Row>
      <View style={{ flex: 1 }}>{typeof children === "string" || typeof children === "number" ? <Txt variant="small">{children}</Txt> : children}</View>
    </Row>
  )
  return onPress ? (
    <Touchable onPress={onPress} style={{ borderRadius: radius.block, marginHorizontal: -space.xs, paddingHorizontal: space.xs }}>
      {content}
    </Touchable>
  ) : (
    content
  )
}
export function PropertyList({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[{ marginBottom: space.lg }, style]}>{children}</View>
}

/** select/multi-select 태그 */
export function Tag({ label, tone = "default", dot = false }: { label: string; tone?: NotionColor; dot?: boolean }) {
  const c = NOTION_COLORS[tone]
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 5, alignSelf: "flex-start", paddingHorizontal: 6, paddingVertical: 2, borderRadius: radius.tag, backgroundColor: c.bg }}>
      {dot ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.dot }} /> : null}
      <Txt variant="caption" color={c.text} numberOfLines={1} style={{ fontWeight: "500" }}>
        {label}
      </Txt>
    </View>
  )
}

/**
 * 목록 행 = 노션 데이터베이스 리스트 뷰의 한 페이지.
 * 왼쪽(이모지·아이콘·썸네일) / 제목 + 부제 / 오른쪽 메타 / 꺾쇠
 */
export function ListRow({
  emoji,
  icon,
  thumbnail,
  title,
  subtitle,
  meta,
  right,
  chevron,
  onPress,
  disabled,
  numberOfLines = 1,
}: {
  emoji?: string
  icon?: LucideIcon
  thumbnail?: string | null
  title: string
  subtitle?: ReactNode
  meta?: ReactNode
  right?: ReactNode
  chevron?: boolean
  onPress?: () => void
  disabled?: boolean
  numberOfLines?: number
}) {
  const inner = (
    <Row gap={space.md} style={{ minHeight: 48, paddingVertical: space.sm }}>
      {thumbnail ? (
        <Image source={{ uri: thumbnail }} style={{ width: 52, height: 52, borderRadius: radius.block, backgroundColor: color.bgSubtle }} />
      ) : emoji ? (
        <Txt style={{ fontSize: 20, lineHeight: 26, width: 26, textAlign: "center" }}>{emoji}</Txt>
      ) : icon ? (
        <Icon as={icon} size={20} tone="secondary" />
      ) : null}
      <View style={{ flex: 1, gap: 2 }}>
        <Txt variant="bodyStrong" numberOfLines={numberOfLines} tone={disabled ? "disabled" : "default"}>
          {title}
        </Txt>
        {subtitle ? typeof subtitle === "string" ? <Txt variant="small" tone="secondary" numberOfLines={2}>{subtitle}</Txt> : subtitle : null}
        {meta ? <View style={{ marginTop: 2 }}>{typeof meta === "string" ? <Txt variant="caption" tone="tertiary">{meta}</Txt> : meta}</View> : null}
      </View>
      {right}
      {chevron ? <Icon as={ChevronRight} size={16} tone="tertiary" /> : null}
    </Row>
  )
  return onPress ? (
    <Touchable onPress={onPress} disabled={disabled} style={{ borderRadius: radius.block, marginHorizontal: -space.sm, paddingHorizontal: space.sm }}>
      {inner}
    </Touchable>
  ) : (
    inner
  )
}

/**
 * 지표 블록. value=null 이면 "데이터 부족"을 숫자 자리에 쓴다(추정치 표시 금지).
 * caption에는 분모·기간을 적는다.
 */
export function Metric({ label, value, unit, caption, insufficient, style }: {
  label: string
  value: string | null
  unit?: string
  caption?: string
  insufficient?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const empty = insufficient || value === null
  return (
    <View style={[{ paddingVertical: space.md, gap: space.xxs }, style]}>
      <Txt variant="caption" tone="secondary">
        {label}
      </Txt>
      {empty ? (
        <Txt variant="h3" tone="tertiary">
          데이터 부족
        </Txt>
      ) : (
        <Row gap={3} align="flex-end">
          <Txt variant="metric">{value}</Txt>
          {unit ? (
            <Txt variant="small" tone="secondary" style={{ marginBottom: 3 }}>
              {unit}
            </Txt>
          ) : null}
        </Row>
      )}
      {caption ? (
        <Txt variant="caption" tone="tertiary">
          {caption}
        </Txt>
      ) : null}
    </View>
  )
}

/**
 * (v2 추가, B) 페이지 커버: 노션 페이지 상단 커버 이미지. 사진은 시설 커버에만 쓴다(장식용 사진 금지).
 * Screen 본문 안에서 좌우 패딩을 상쇄해 화면 폭을 채운다. uri가 없으면 아무것도 그리지 않는다.
 */
export function Cover({ uri, height = 160, accessibilityLabel }: { uri: string | null | undefined; height?: number; accessibilityLabel?: string }) {
  if (!uri) return null
  return (
    <Image
      source={{ uri }}
      accessibilityLabel={accessibilityLabel}
      resizeMode="cover"
      style={{ height, marginHorizontal: -PAGE_PADDING, marginTop: -space.lg, marginBottom: space.lg, backgroundColor: color.bgSubtle }}
    />
  )
}

/** 노션 사용자 아바타: 회색 원 + 첫 글자 */
export function Avatar({ name, size = 32, uri }: { name: string; size?: number; uri?: string | null }) {
  if (uri) return <Image source={{ uri }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color.bgSubtle }} />
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: NOTION_COLORS.gray.bg, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: color.border }}>
      <Txt variant={size >= 48 ? "h2" : "smallStrong"} tone="secondary">
        {name.slice(0, 1)}
      </Txt>
    </View>
  )
}

/** 테두리 있는 묶음(데이터베이스 갤러리 카드·목록 그룹) */
export function Card({ children, onPress, style, padded = true }: { children: ReactNode; onPress?: () => void; style?: StyleProp<ViewStyle>; padded?: boolean }) {
  const base: StyleProp<ViewStyle> = [{ borderWidth: 1, borderColor: color.border, borderRadius: radius.card, padding: padded ? space.md : 0, backgroundColor: color.bg, overflow: "hidden" }, style]
  return onPress ? (
    <Touchable onPress={onPress} style={base}>
      {children}
    </Touchable>
  ) : (
    <View style={base}>{children}</View>
  )
}

import { View } from "react-native"
import { Button, Row, Txt, space } from "@ownd/ui"

export function OwnerPageHeader({ emoji, title, description }: { emoji: string; title: string; description?: string }) {
  return (
    <View style={{ marginBottom: space.xl }}>
      <Row align="flex-start" gap={space.sm}>
        <Txt style={{ fontSize: 24, lineHeight: 32 }}>{emoji}</Txt>
        <Txt variant="pageTitle" style={{ flex: 1, flexShrink: 1 }}>
          {title}
        </Txt>
      </Row>
      {description ? (
        <Txt variant="small" tone="secondary" style={{ marginTop: space.xs }}>
          {description}
        </Txt>
      ) : null}
    </View>
  )
}

export function OwnerEmptyState({
  emoji = "🗂️",
  title,
  description,
  action,
}: {
  emoji?: string
  title: string
  description?: string
  action?: { label: string; onPress: () => void }
}) {
  return (
    <View style={{ paddingVertical: space.xl, gap: space.xs }}>
      <Row align="flex-start" gap={space.sm}>
        <Txt style={{ width: 26, fontSize: 20, lineHeight: 26, textAlign: "center" }}>{emoji}</Txt>
        <View style={{ flex: 1, gap: space.xs }}>
          <Txt variant="bodyStrong">{title}</Txt>
          {description ? (
            <Txt variant="small" tone="secondary">
              {description}
            </Txt>
          ) : null}
        </View>
      </Row>
      {action ? <Button kind="secondary" size="sm" label={action.label} onPress={action.onPress} style={{ alignSelf: "flex-start", marginTop: space.sm }} /> : null}
    </View>
  )
}

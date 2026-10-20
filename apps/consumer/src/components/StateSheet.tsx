// 예약·결제 흐름의 상태 안내 시트: 예약 불가·가격 변경·결제 실패·점유 만료·연결 불가.
// 상태 자체는 서버가 정한다. 앱은 서버 오류 코드/상태를 받아 다음 행동을 안내만 한다.
import type { ReactNode } from "react"
import { View } from "react-native"
import { Button, Callout, Sheet, Txt, space } from "@ownd/ui"

export type StateSheetKind = "booking-error" | "price-changed" | "payment-error" | "hold-expired" | "network-error" | "generic"

const COPY: Record<StateSheetKind, { emoji: string; title: string; body: string; tone: "red" | "yellow" | "gray" }> = {
  "booking-error": { emoji: "⛔", title: "이미 예약된 시간이에요", body: "다른 분이 먼저 이 시간을 확보했어요. 다른 시간을 선택해주세요.", tone: "red" },
  "price-changed": { emoji: "💱", title: "가격이 바뀌었어요", body: "사장님이 방금 가격을 바꿨어요. 바뀐 가격으로 예약할지 확인해주세요.", tone: "yellow" },
  "payment-error": { emoji: "💳", title: "결제가 완료되지 않았어요", body: "테스트 PG가 결제 실패를 알렸어요. 다시 결제하거나 다른 시간을 선택할 수 있어요.", tone: "red" },
  "hold-expired": { emoji: "⏱️", title: "확보 시간이 지났어요", body: "결제 대기 시간 안에 결제가 끝나지 않아 서버가 이 시간을 풀었어요. 다시 예약해주세요.", tone: "yellow" },
  "network-error": { emoji: "📡", title: "서버에 연결할 수 없어요", body: "네트워크 상태를 확인한 뒤 다시 시도해주세요.", tone: "gray" },
  generic: { emoji: "⚠️", title: "요청을 처리하지 못했어요", body: "잠시 후 다시 시도해주세요.", tone: "gray" },
}

export function StateSheet({
  kind,
  open,
  onClose,
  message,
  extra,
  primaryLabel,
  onPrimary,
  secondaryLabel,
  onSecondary,
}: {
  kind: StateSheetKind
  open: boolean
  onClose: () => void
  message?: string
  extra?: ReactNode
  primaryLabel?: string
  onPrimary?: () => void
  secondaryLabel?: string
  onSecondary?: () => void
}) {
  const c = COPY[kind]
  return (
    <Sheet
      visible={open}
      onClose={onClose}
      title={c.title}
      footer={
        <View style={{ gap: space.sm }}>
          <Button full label={primaryLabel ?? (kind === "network-error" ? "다시 시도" : "확인")} onPress={onPrimary ?? onClose} />
          {secondaryLabel ? <Button full kind="secondary" label={secondaryLabel} onPress={onSecondary ?? onClose} /> : null}
        </View>
      }
    >
      <Callout emoji={c.emoji} tone={c.tone}>
        {message && message !== c.body ? `${c.body}\n${message}` : c.body}
      </Callout>
      {extra ? <View style={{ marginTop: space.md }}>{extra}</View> : null}
      <Txt variant="caption" tone="tertiary" style={{ marginTop: space.md }}>
        예약·결제 상태는 서버가 확정해요. 이 화면은 서버 응답을 그대로 보여줘요.
      </Txt>
    </Sheet>
  )
}

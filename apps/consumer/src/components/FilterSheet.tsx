// 필터 시트(시설 유형·편의시설·가격 상한). 적용 시 현재 조건과의 차이를 구조화 ops로 만들어 서버 턴에 보낸다.
import { useState } from "react"
import { View } from "react-native"
import type { ConditionState, StructuredOp } from "@ownd/core/contract"
import { Button, Chip, Row, Sheet, Txt, space, useOpenEdge } from "@ownd/ui"
import { money } from "../lib/format"
import { FILTER_TOGGLES, PRICE_MAX, PRICE_STEPS, UNSUPPORTED_TOGGLES, buildFilterOps, filterStateFrom, type FilterState, type OwnershipChoice } from "../search/ops"

function Label({ children }: { children: string }) {
  return (
    <Txt variant="smallStrong" style={{ marginTop: space.lg, marginBottom: space.sm }}>
      {children}
    </Txt>
  )
}

export function FilterSheet({ open, onClose, conditions, onApply, busy }: { open: boolean; onClose: () => void; conditions: ConditionState[]; onApply: (ops: StructuredOp[]) => void; busy: boolean }) {
  const [state, setState] = useState<FilterState>(() => filterStateFrom(conditions))
  if (useOpenEdge(open)) setState(filterStateFrom(conditions))
  const ops = buildFilterOps(conditions, state)
  return (
    <Sheet
      visible={open}
      onClose={onClose}
      title="필터"
      footer={
        <Button
          full
          label={ops.length ? `조건 ${ops.length}개 반영하고 검색` : "닫기"}
          disabled={busy}
          onPress={() => {
            if (ops.length) onApply(ops)
            onClose()
          }}
        />
      }
    >
      <Txt variant="small" tone="secondary">선택한 조건은 대화 검색의 필수 조건으로 기록돼요.</Txt>
      <Label>시설 유형</Label>
      <Row gap={space.xs + 2}>
        {(["전체", "공공", "민간"] as OwnershipChoice[]).map((t) => (
          <Chip key={t} label={t} selected={state.type === t} onPress={() => setState((s) => ({ ...s, type: t }))} />
        ))}
      </Row>
      <Label>편의시설 · 예약 조건</Label>
      <Row wrap gap={space.xs + 2}>
        {FILTER_TOGGLES.map((t) => {
          const unsupported = UNSUPPORTED_TOGGLES.includes(t)
          const on = state.toggles.includes(t)
          return (
            <Chip
              key={t}
              label={unsupported ? `${t} · 준비 중` : t}
              selected={on}
              onPress={unsupported ? undefined : () => setState((s) => ({ ...s, toggles: on ? s.toggles.filter((v) => v !== t) : [...s.toggles, t] }))}
            />
          )
        })}
      </Row>
      <Label>가격 상한 (1회 이용)</Label>
      <Row wrap gap={space.xs + 2}>
        {PRICE_STEPS.map((p) => (
          <Chip key={p} label={p >= PRICE_MAX ? "제한 없음" : `${money(p)} 이하`} selected={state.maxPrice === p} onPress={() => setState((s) => ({ ...s, maxPrice: p }))} />
        ))}
      </Row>
      <View style={{ height: space.md }} />
    </Sheet>
  )
}

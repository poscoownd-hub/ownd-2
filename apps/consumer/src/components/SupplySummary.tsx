// 검색 당시 공급 요약(supply_snapshots)과 적용 조건·가중치, 0건이면 공급 요약 콜아웃 + 완화 칩(사용자가 눌러야 RELAX).
import { View } from "react-native"
import type { ConditionState, ExecutionRes, StructuredOp } from "@ownd/core/contract"
import { Button, Callout, Chip, Property, Row, Toggle, Txt, space } from "@ownd/ui"
import { money } from "../lib/format"
import { conditionLabel } from "../lib/labels"

export function SupplyToggle({ execution }: { execution: ExecutionRes }) {
  const s = execution.supply
  return (
    <Toggle title={`검색 당시 공급 · 조건 통과 ${s.facilitiesAfterFilter}/${s.facilitiesBeforeFilter}곳`}>
      <View style={{ gap: space.xxs }}>
        <Property label="예약 가능 슬롯">{`${s.availableSlotsAfterFilter}개`}</Property>
        <Property label="가격 범위">{s.priceMin && s.priceMax ? `${money(s.priceMin)} ~ ${money(s.priceMax)}${s.priceMedian ? ` (중앙값 ${money(s.priceMedian)})` : ""}` : "—"}</Property>
        <Txt variant="caption" tone="secondary" style={{ marginTop: space.sm, marginBottom: space.xs }}>
          이 결과에 쓰인 조건 (실행 시점 고정)
        </Txt>
        {execution.executionConditions.length === 0 ? (
          <Txt variant="small" tone="tertiary">조건 없이 기본 정렬({execution.execution.sortPolicyVersion})로 보여드렸어요.</Txt>
        ) : (
          execution.executionConditions.map((c) => (
            <Property key={c.conditionVersionId} label={c.mode === "FILTER" ? "필수" : "선호"}>
              {`${c.label}${c.normalizedWeight === null ? "" : ` · 가중치 ${Math.round(c.normalizedWeight * 100)}%`}`}
            </Property>
          ))
        )}
        <Txt variant="caption" tone="tertiary" style={{ marginTop: space.sm }}>
          점수 함수 {execution.execution.algorithmVersion}
        </Txt>
      </View>
    </Toggle>
  )
}

export function ZeroResult({
  execution,
  conditions,
  busy,
  onOps,
  onReset,
  readOnly = false,
}: {
  execution: ExecutionRes
  conditions: ConditionState[]
  busy: boolean
  onOps: (ops: StructuredOp[]) => void
  onReset: () => void
  readOnly?: boolean
}) {
  const s = execution.supply
  const relax = s.relaxableConditionIds
    .map((id) => conditions.find((c) => c.condition.conditionId === id))
    .filter((c): c is ConditionState => !!c && c.condition.currentStatus !== "ENDED")
  return (
    <View style={{ gap: space.md, paddingVertical: space.md }}>
      <Callout emoji="🔍" tone="gray" title="조건에 맞는 운동 공간이 없어요">
        {`검색 당시 이 범위에 시설 ${s.facilitiesBeforeFilter}곳이 있었지만, 필수 조건 ${s.appliedFilters.length}개를 모두 만족하는 곳은 없었어요.`}
      </Callout>
      {relax.length > 0 && !readOnly ? (
        <View style={{ gap: space.sm }}>
          <Txt variant="small" tone="secondary">이 조건을 완화하면 찾을 수 있어요 · 눌러야 적용돼요</Txt>
          <Row wrap gap={space.xs + 2}>
            {relax.map((c) => (
              <Chip key={c.condition.conditionId} label={`‘${conditionLabel(c)}’ 완화하기`} onPress={busy ? undefined : () => onOps([{ op: "RELAX", conditionId: c.condition.conditionId }])} />
            ))}
          </Row>
        </View>
      ) : null}
      <Button kind="secondary" size="sm" label="검색 조건 초기화" onPress={onReset} />
    </View>
  )
}

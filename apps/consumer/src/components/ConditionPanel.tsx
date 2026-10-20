// 현재 조건 칩 줄 + 이번 턴 변경 한 줄 요약 + PENDING 확인 질문 + 해석 못한 표현 + 충돌 안내.
// 칩 ✕ = REMOVE op, 확인 옵션 = CONFIRM op. 모두 서버 턴으로 보낸다(앱은 조건을 직접 바꾸지 않는다).
import { View } from "react-native"
import type { ConditionState, StructuredOp, TurnRes } from "@ownd/core/contract"
import { Button, Callout, Chip, Row, Txt, space } from "@ownd/ui"
import { ACTION_LABEL, conditionLabel } from "../lib/labels"
import { liveConditions } from "../search/SearchContext"

/** 칩 위의 강도 표시: 필수 / 선호(약하게) / 선호 ↑(보통) / 선호 ↑↑(가장 중요) / 확인 필요 */
function chipMode(c: ConditionState): string {
  if (c.version.status === "PENDING") return "확인 필요"
  if (c.version.mode === "FILTER") return "필수"
  return c.version.priority === "HIGH" ? "선호 ↑↑" : c.version.priority === "MEDIUM" ? "선호 ↑" : "선호"
}

/** 조건 칩(노션 필터 버튼): 필수는 파란 선택 상태, 선호·확인 필요는 기본. ✕ = REMOVE */
function ConditionChip({ c, onRemove, disabled }: { c: ConditionState; onRemove?: () => void; disabled?: boolean }) {
  return (
    <Chip
      label={`${conditionLabel(c)} · ${chipMode(c)}`}
      selected={c.version.status === "ACTIVE" && c.version.mode === "FILTER"}
      onRemove={onRemove && !disabled ? onRemove : undefined}
    />
  )
}

function sortConditions(list: ConditionState[]) {
  const rank = (c: ConditionState) => (c.version.status === "PENDING" ? 2 : c.version.mode === "FILTER" ? 0 : 1)
  const pr = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const
  return [...list].sort((a, b) => rank(a) - rank(b) || (a.version.priority ? pr[a.version.priority] : 3) - (b.version.priority ? pr[b.version.priority] : 3))
}

/** "방금 바뀜: 주차 필수 추가 · 이전 조건은 그대로 유지돼요" */
function TurnChangeLine({ lastTurn, conditions }: { lastTurn: TurnRes | null; conditions: ConditionState[] }) {
  const byId = new Map(conditions.map((c) => [c.condition.conditionId, c]))
  const all = lastTurn?.transitions ?? []
  const changes = all.filter((t) => t.action !== "NO_CHANGE")
  if (!changes.length) return null
  const kept = all.some((t) => t.action === "NO_CHANGE")
  return (
    <Txt variant="caption" tone="tertiary" style={{ marginTop: space.sm }}>
      방금 바뀜:{" "}
      {changes.map((t, i) => {
        const c = byId.get(t.conditionId)
        return (
          <Txt key={t.transitionId} variant="caption" tone="tertiary">
            {i > 0 ? " · " : ""}
            <Txt variant="caption" style={{ fontWeight: "500" }}>
              {c ? `${conditionLabel(c)}${c.version.mode === "FILTER" && c.version.status === "ACTIVE" ? " 필수" : ""}` : "조건"}
            </Txt>{" "}
            {ACTION_LABEL[t.action]}
          </Txt>
        )
      })}
      {kept ? " · 이전 조건은 그대로 유지돼요" : ""}
    </Txt>
  )
}

export function ConditionPanel({
  conditions,
  lastTurn,
  conflictMessage,
  busy,
  onOps,
}: {
  conditions: ConditionState[]
  lastTurn: TurnRes | null
  conflictMessage: string | null
  busy: boolean
  onOps: (ops: StructuredOp[]) => void
}) {
  const live = sortConditions(liveConditions(conditions))
  const byId = new Map(conditions.map((c) => [c.condition.conditionId, c]))
  const blocked = lastTurn?.blockedReason ?? (conflictMessage ? "CONDITION_CONFLICT" : null)
  const confirmations = lastTurn?.confirmations ?? []
  const unparsed = lastTurn?.unparsed ?? []
  return (
    <View style={{ gap: space.sm }}>
      {live.length === 0 ? (
        <Txt variant="caption" tone="tertiary">아직 적용된 조건이 없어요</Txt>
      ) : (
        <Row wrap gap={space.xs + 2}>
          {live.map((c) => (
            <ConditionChip key={c.condition.conditionId} c={c} disabled={busy} onRemove={() => onOps([{ op: "REMOVE", conditionId: c.condition.conditionId }])} />
          ))}
        </Row>
      )}
      <TurnChangeLine lastTurn={lastTurn} conditions={conditions} />
      {confirmations.map((q) => {
        const c = byId.get(q.conditionId)
        return (
          <Callout key={q.conditionId} emoji="❓" tone="yellow" title={q.question}>
            <View style={{ gap: space.sm }}>
              <Txt variant="caption" tone="secondary">
                확인 전까지 이 조건은 검색에 반영되지 않아요{c?.version.pendingReason ? ` · ${c.version.pendingReason}` : ""}
              </Txt>
              <Row wrap gap={space.xs + 2}>
                {(q.options ?? []).map((o) => (
                  <Button key={o.label} kind="secondary" size="sm" label={o.label} disabled={busy} onPress={() => onOps([{ op: "CONFIRM", conditionId: q.conditionId, payload: o.payload }])} />
                ))}
                {!q.options?.length ? <Button kind="secondary" size="sm" label="네, 그렇게 적용해주세요" disabled={busy} onPress={() => onOps([{ op: "CONFIRM", conditionId: q.conditionId }])} /> : null}
                <Button kind="ghost" size="sm" label="이 조건은 빼기" disabled={busy} onPress={() => onOps([{ op: "REMOVE", conditionId: q.conditionId }])} />
              </Row>
            </View>
          </Callout>
        )
      })}
      {unparsed.length > 0 ? (
        <Callout emoji="💬" tone="gray">
          {`${unparsed.map((u) => `‘${u}’`).join(", ")}${unparsed.length > 1 ? " 같은 표현은" : "은(는)"} 아직 이해하지 못해 검색에 반영하지 않았어요. 다른 말로 표현해 주시면 다시 해석할게요.`}
        </Callout>
      ) : null}
      {blocked === "CONDITION_CONFLICT" ? (
        <Callout emoji="⚠️" tone="red" title="서로 맞지 않는 필수 조건이 있어 검색하지 않았어요">
          <View style={{ gap: space.sm }}>
            <Txt variant="small" tone="secondary">
              {conflictMessage ?? "아래 필수 조건 중 하나를 빼거나 바꿔주세요. 어떤 조건을 우선할지 정해주시면 다시 검색할게요."}
            </Txt>
            <Row wrap gap={space.xs + 2}>
              {live
                .filter((c) => c.version.mode === "FILTER" && c.version.status === "ACTIVE")
                .map((c) => (
                  <ConditionChip key={c.condition.conditionId} c={c} disabled={busy} onRemove={() => onOps([{ op: "REMOVE", conditionId: c.condition.conditionId }])} />
                ))}
            </Row>
          </View>
        </Callout>
      ) : null}
      {blocked === "MISSING_REQUIRED" ? <Callout emoji="⏸️" tone="yellow">검색에 꼭 필요한 값이 확인되지 않아 검색을 보류했어요. 위 질문에 답해주세요.</Callout> : null}
    </View>
  )
}

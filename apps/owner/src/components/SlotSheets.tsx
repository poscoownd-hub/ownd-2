// 예약 탭 > 시간표 뷰 전용 편집 시트(공급 편집은 이 화면에만 — docs/SCREENS.md 원칙 #3).
// - SlotSheet: 빈 슬롯 1개의 가격 변경·차단 / 차단 해제
// - BulkPriceSheet: 선택한 날짜의 여러 슬롯 가격 변경
// - GenerateSlotsSheet: 슬롯 만들기(기간·시작 시각·이용 시간·가격)
// 규칙(겹침·운영시간·지난 시간·예약된 슬롯 등)은 서버가 판정하고, 시트는 결과(생성/건너뜀·오류)를 그대로 보여준다.
import { useMemo, useState } from "react"
import { View } from "react-native"
import type { Facility, OwnerSlotView, PricingUnit, Space } from "@ownd/core/contract"
import {
  Button,
  Callout,
  Checkbox,
  Chip,
  Divider,
  OptionList,
  Property,
  PropertyList,
  Row,
  SLOT_AVAILABILITY_TAG,
  Section,
  Sheet,
  StatusTag,
  TextField,
  Txt,
  space,
  useToast,
  useChangeEdge,
  useOpenEdge,
} from "@ownd/ui"
import { api, errorMessage } from "../lib/api"
import { addDays, localTime, num, slotRange, todayIn, won } from "../lib/format"

function parsePrice(v: string): number | null {
  const n = Number(v.replace(/[^0-9]/g, ""))
  return v.trim() && Number.isFinite(n) ? n : null
}

/** (D14) 가격 단위 선택: 1회 대관(슬롯 1건 금액) / 1인당(인원 × 1인 가격). 어느 쪽이든 한 예약이 슬롯을 점유한다 */
function UnitPicker({ value, onChange }: { value: PricingUnit; onChange: (u: PricingUnit) => void }) {
  return (
    <View style={{ marginBottom: space.md }}>
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.xs }}>
        가격 단위
      </Txt>
      <Row gap={space.xs + 2}>
        <Chip label="1회 대관" selected={value === "SLOT"} onPress={() => onChange("SLOT")} />
        <Chip label="1인당" selected={value === "PER_PERSON"} onPress={() => onChange("PER_PERSON")} />
      </Row>
      {value === "PER_PERSON" ? (
        <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
          결제 금액 = 1인 가격 × 예약 인원. 한 시간에 한 팀만 받아요(여러 팀이 정원을 나눠 쓰는 방식은 아직 없어요).
        </Txt>
      ) : null}
    </View>
  )
}
const unitSuffix = (u: PricingUnit) => (u === "PER_PERSON" ? " / 1인" : "")

// ── 슬롯 1개 ─────────────────────────────────────────────
export function SlotSheet({ slot, facility, onClose, onDone }: { slot: OwnerSlotView | null; facility: Facility; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [mode, setMode] = useState<"main" | "price" | "block">("main")
  const [price, setPrice] = useState("")
  const [unit, setUnit] = useState<PricingUnit>("SLOT")
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  // 다른 슬롯을 열 때만 그 슬롯 값으로 초기화(같은 슬롯이 동기화로 다시 와도 입력 중인 가격 유지)
  if (useChangeEdge(slot?.slotId ?? null)) {
    setMode("main")
    setPrice(slot?.currentPrice ? String(slot.currentPrice.amount) : "")
    setUnit(slot?.pricingUnit ?? "SLOT")
    setReason("")
  }
  if (!slot) return null
  const tz = facility.timezone
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try {
      await fn()
      toast(done)
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const blocked = slot.availability === "BLOCKED"
  const footer =
    mode === "price" ? (
      <Button
        full
        label="가격 저장"
        busy={busy}
        disabled={parsePrice(price) === null}
        onPress={() => run(() => api.owner.setPrices({ slotIds: [slot.slotId], price: { amount: parsePrice(price)!, currency: "KRW" }, pricingUnit: unit, reason: reason.trim() || undefined }), "가격을 바꿨어요")}
      />
    ) : mode === "block" ? (
      <Button full kind="danger" label="이 시간 차단" busy={busy} disabled={!reason.trim()} onPress={() => run(() => api.owner.blockSlot(slot.slotId, reason.trim()), "차단했어요")} />
    ) : blocked ? (
      <Button full label="차단 해제" busy={busy} onPress={() => run(() => api.owner.unblockSlot(slot.slotId), "차단을 풀었어요")} />
    ) : (
      <Row gap={space.sm}>
        <Button kind="secondary" label="가격 변경" onPress={() => setMode("price")} style={{ flex: 1 }} />
        <Button kind="danger" label="차단" onPress={() => setMode("block")} style={{ flex: 1 }} />
      </Row>
    )
  return (
    <Sheet visible onClose={onClose} title={mode === "price" ? "가격 변경" : mode === "block" ? "시간 차단" : "빈 슬롯"} footer={footer}>
      <PropertyList>
        <Property label="공간">{slot.spaceName}</Property>
        <Property label="일시">{slotRange(slot.startsAt, slot.endsAt, tz)}</Property>
        <Property label="상태">
          <StatusTag map={SLOT_AVAILABILITY_TAG} value={slot.availability} />
        </Property>
        <Property label="현재 가격">{slot.currentPrice ? `${won(slot.currentPrice)}${unitSuffix(slot.pricingUnit)}` : "가격 없음"}</Property>
        {blocked && slot.blockReason ? <Property label="차단 사유">{slot.blockReason}</Property> : null}
      </PropertyList>
      {mode === "price" ? (
        <>
          <UnitPicker value={unit} onChange={setUnit} />
          <TextField label="새 가격(원)" value={price} onChangeText={setPrice} keyboardType="number-pad" placeholder="30000" hint={parsePrice(price) !== null ? `${won(parsePrice(price))}${unitSuffix(unit)}` : undefined} />
          <TextField label="변경 사유(선택)" value={reason} onChangeText={setReason} placeholder="예: 주말 저녁 가격 조정" />
          <Txt variant="caption" tone="tertiary">이미 받은 예약의 금액은 바뀌지 않아요(예약 당시 가격 보존). 변경은 시설 변경 이력에 남아요.</Txt>
        </>
      ) : mode === "block" ? (
        <TextField label="차단 사유" value={reason} onChangeText={setReason} placeholder="예: 구장 보수" />
      ) : null}
    </Sheet>
  )
}

// ── 여러 슬롯 가격 변경 ──────────────────────────────────
export function BulkPriceSheet({ visible, date, slots, facility, onClose, onDone }: { visible: boolean; date: string; slots: OwnerSlotView[]; facility: Facility; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  // 예약이 없는 앞으로의 슬롯만 후보(서버가 최종 판정)
  const candidates = useMemo(() => slots.filter((s) => !s.booking && (s.availability === "AVAILABLE" || s.availability === "NO_PRICE" || s.availability === "BLOCKED")), [slots])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [price, setPrice] = useState("")
  const [unit, setUnit] = useState<PricingUnit>("SLOT")
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  // 열 때·날짜가 바뀔 때만 그날 후보 전체 선택으로 초기화(훅은 항상 둘 다 호출)
  const opened = useOpenEdge(visible)
  const dateChanged = useChangeEdge(date)
  if (opened || (dateChanged && visible)) {
    setPicked(new Set(candidates.map((c) => c.slotId)))
    setPrice("")
    setUnit("SLOT")
    setReason("")
  }
  const tz = facility.timezone
  const all = picked.size === candidates.length && candidates.length > 0
  const submit = async () => {
    setBusy(true)
    try {
      const r = await api.owner.setPrices({ slotIds: [...picked], price: { amount: parsePrice(price)!, currency: "KRW" }, pricingUnit: unit, reason: reason.trim() || undefined })
      toast(`${r.updated.length}개 슬롯 가격을 바꿨어요`)
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const bySpace = new Map<string, OwnerSlotView[]>()
  for (const c of candidates) bySpace.set(c.spaceName, [...(bySpace.get(c.spaceName) ?? []), c])
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="여러 슬롯 가격 변경"
      footer={<Button full label={`${picked.size}개 슬롯 가격 저장`} busy={busy} disabled={!picked.size || parsePrice(price) === null} onPress={submit} />}
    >
      <UnitPicker value={unit} onChange={setUnit} />
      <TextField label="새 가격(원)" value={price} onChangeText={setPrice} keyboardType="number-pad" placeholder="30000" hint={parsePrice(price) !== null ? `${won(parsePrice(price))}${unitSuffix(unit)}` : undefined} />
      <TextField label="변경 사유(선택)" value={reason} onChangeText={setReason} placeholder="예: 평일 오전 할인" />
      {candidates.length ? (
        <>
          <Checkbox checked={all} onChange={(v) => setPicked(v ? new Set(candidates.map((c) => c.slotId)) : new Set())} label={`이 날짜의 예약 없는 슬롯 모두 (${candidates.length})`} />
          <Divider style={{ marginVertical: space.sm }} />
          {[...bySpace.entries()].map(([name, rows]) => (
            <Section key={name} title={name} style={{ marginBottom: space.md }}>
              {rows.map((s) => (
                <Checkbox
                  key={s.slotId}
                  checked={picked.has(s.slotId)}
                  onChange={(v) =>
                    setPicked((p) => {
                      const n = new Set(p)
                      if (v) n.add(s.slotId)
                      else n.delete(s.slotId)
                      return n
                    })
                  }
                  label={`${localTime(s.startsAt, tz)} · ${s.currentPrice ? `${won(s.currentPrice)}${unitSuffix(s.pricingUnit)}` : "가격 없음"}${s.availability === "BLOCKED" ? " · 차단" : ""}`}
                />
              ))}
            </Section>
          ))}
        </>
      ) : (
        <Callout emoji="🗓️">이 날짜에는 가격을 바꿀 수 있는(예약 없는 앞으로의) 슬롯이 없어요.</Callout>
      )}
    </Sheet>
  )
}

// ── 슬롯 만들기 ──────────────────────────────────────────
const DURATIONS = [60, 90, 120]
function hourOptions(f: Facility): string[] {
  const days = Object.values(f.operatingHours).filter((d): d is { open: string; close: string } => !!d)
  if (!days.length) return []
  const open = Math.min(...days.map((d) => Number(d.open.slice(0, 2))))
  const close = Math.max(...days.map((d) => Math.ceil(Number(d.close.slice(0, 2)) + Number(d.close.slice(3)) / 60)))
  return Array.from({ length: Math.max(0, close - open) }, (_, i) => `${String(open + i).padStart(2, "0")}:00`)
}

export function GenerateSlotsSheet({ visible, facility, spaces, onClose, onDone }: { visible: boolean; facility: Facility; spaces: Space[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const today = todayIn(facility.timezone)
  const [spaceId, setSpaceId] = useState<string | null>(null)
  const [from, setFrom] = useState(today)
  const [to, setTo] = useState(addDays(today, 6))
  const [times, setTimes] = useState<Set<string>>(new Set())
  const [duration, setDuration] = useState(60)
  const [price, setPrice] = useState("")
  const [unit, setUnit] = useState<PricingUnit>("SLOT")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ created: number; skipped: { startsAt: string; reason: string }[] } | null>(null)
  if (useOpenEdge(visible)) {
    setSpaceId(spaces[0]?.spaceId ?? null)
    setFrom(today)
    setTo(addDays(today, 6))
    setTimes(new Set())
    setPrice("")
    setUnit("SLOT")
    setResult(null)
  }
  const hours = hourOptions(facility)
  const submit = async () => {
    if (!spaceId) return
    setBusy(true)
    try {
      const p = parsePrice(price)
      const r = await api.owner.generateSlots(spaceId, { fromDate: from.trim(), toDate: to.trim(), startTimes: [...times].sort(), durationMinutes: duration, price: p === null ? null : { amount: p, currency: "KRW" }, pricingUnit: unit })
      setResult({ created: r.created.length, skipped: r.skipped })
      toast(`${r.created.length}개 만들었어요${r.skipped.length ? ` · ${r.skipped.length}개 건너뜀` : ""}`)
      onDone()
      if (!r.skipped.length) onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  // 건너뛴 이유별 개수(서버가 준 사유 문구 그대로)
  const reasons = new Map<string, number>()
  for (const s of result?.skipped ?? []) reasons.set(s.reason, (reasons.get(s.reason) ?? 0) + 1)
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="슬롯 만들기"
      footer={<Button full label="슬롯 만들기" busy={busy} disabled={!spaceId || !times.size} onPress={submit} />}
    >
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.xs }}>
        공간
      </Txt>
      <OptionList options={spaces.map((s) => ({ value: s.spaceId, label: s.name, description: `최대 ${s.capacity}명` }))} value={spaceId} onChange={setSpaceId} />
      <Row gap={space.sm} style={{ marginTop: space.md }}>
        <View style={{ flex: 1 }}>
          <TextField label="시작 날짜" value={from} onChangeText={setFrom} placeholder="YYYY-MM-DD" autoCapitalize="none" />
        </View>
        <View style={{ flex: 1 }}>
          <TextField label="끝 날짜" value={to} onChangeText={setTo} placeholder="YYYY-MM-DD" autoCapitalize="none" />
        </View>
      </Row>
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.sm }}>
        시작 시각 {times.size ? `· ${times.size}개 선택` : ""}
      </Txt>
      <Row wrap gap={space.xs}>
        {hours.map((h) => (
          <Chip
            key={h}
            label={h}
            selected={times.has(h)}
            onPress={() =>
              setTimes((t) => {
                const n = new Set(t)
                if (n.has(h)) n.delete(h)
                else n.add(h)
                return n
              })
            }
          />
        ))}
      </Row>
      <Txt variant="small" tone="secondary" style={{ marginTop: space.lg, marginBottom: space.sm }}>
        이용 시간
      </Txt>
      <Row gap={space.xs}>
        {DURATIONS.map((d) => (
          <Chip key={d} label={`${d}분`} selected={duration === d} onPress={() => setDuration(d)} />
        ))}
      </Row>
      <View style={{ marginTop: space.lg }}>
        <UnitPicker value={unit} onChange={setUnit} />
        <TextField label="가격(원)" value={price} onChangeText={setPrice} keyboardType="number-pad" placeholder="비우면 가격 없이 생성" hint={parsePrice(price) !== null ? `${won(parsePrice(price))}${unitSuffix(unit)} / ${duration}분` : "가격 없는 슬롯은 예약을 받을 수 없어요"} />
      </View>
      {result ? (
        <Callout emoji={result.skipped.length ? "⚠️" : "✅"} tone={result.skipped.length ? "yellow" : "green"} title={`${num(result.created)}개 생성 · ${num(result.skipped.length)}개 건너뜀`}>
          {[...reasons.entries()].map(([r, n]) => `${r} ${n}개`).join(" · ") || "모두 만들었어요."}
        </Callout>
      ) : (
        <Txt variant="caption" tone="tertiary">운영시간 밖·지난 시간·기존 슬롯과 겹치는 시간은 서버가 건너뛰고 이유를 알려줘요.</Txt>
      )}
    </Sheet>
  )
}

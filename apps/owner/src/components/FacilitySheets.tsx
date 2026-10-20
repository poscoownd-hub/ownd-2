// 시설 탭 전용 시트(무엇을 파는가 — 시설 정보만. 가격·슬롯 편집 UI는 없다, docs/SCREENS.md 원칙 #3).
// - FacilityFieldSheet: 속성 편집 → PATCH (영업중 전환은 사유 없이, 그 외 변경은 사유와 함께 이력에 남는다)
// - PolicySheet: 취소 규정(새 버전 — 기존 예약은 예약 당시 버전 유지)
// - NewFacilitySheet: 새 시설 등록 3단계(시설 → 공간 → 첫 슬롯)
import { useEffect, useRef, useState } from "react"
import { View } from "react-native"
import type { AmenityKey, Facility, FacilityInput, OperatingHours, OwnerPolicy } from "@ownd/core/contract"
import { AMENITY_KEYS, AMENITY_LABELS, REGIONS, SPORTS } from "@ownd/core/contract"
import { Button, Callout, Checkbox, Chip, OptionList, Row, Sheet, TextField, Txt, space, useOpenEdge, useToast } from "@ownd/ui"
import { LocationPicker } from "./LocationPicker"
import { facilityReasonPolicy } from "./facilityStatusReason"
import { facilityRegistrationMessage } from "./facilityRegistrationValidation"
import { api, errorMessage } from "../lib/api"
import { addDays, todayIn, won } from "../lib/format"
import { OWNERSHIP_LABEL } from "../lib/labels"

export type FacilityField = "name" | "address" | "ownership" | "sports" | "operatingHours" | "parkingInfo" | "amenities" | "description" | "status" | "location"
export const FIELD_LABEL: Record<string, string> = {
  name: "이름",
  address: "주소",
  ownership: "유형",
  sports: "종목",
  operatingHours: "운영시간",
  parkingInfo: "주차",
  amenities: "설비",
  description: "설명",
  status: "운영 상태",
  location: "지도 위치",
  regionCode: "지역",
  regionLabel: "지역 표시명",
  imageKeys: "사진",
  externalBookingUrl: "외부 예약 주소",
  capacity: "정원",
  indoor: "실내/실외",
  attributes: "속성",
  sport: "종목",
  rules: "환불 규칙",
  price: "가격",
  blockReason: "차단 사유",
}
function validCoordinates(lat: string, lng: string): boolean {
  return !!lat.trim() && !!lng.trim() && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180
}

const DAY_KEYS = ["1", "2", "3", "4", "5", "6", "0"] as const
const DAY_LABEL: Record<string, string> = { "0": "일", "1": "월", "2": "화", "3": "수", "4": "목", "5": "금", "6": "토" }

function firstHours(h: OperatingHours): { open: string; close: string } {
  return Object.values(h).find((d): d is { open: string; close: string } => !!d) ?? { open: "08:00", close: "22:00" }
}

export function FacilityFieldSheet({ field, facility, onClose, onDone }: { field: FacilityField | null; facility: Facility; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [text, setText] = useState("")
  const [ownership, setOwnership] = useState<Facility["ownership"]>(facility.ownership)
  const [sports, setSports] = useState<string[]>(facility.sports)
  const [amenities, setAmenities] = useState<AmenityKey[]>(facility.amenities)
  const [open, setOpen] = useState("08:00")
  const [close, setClose] = useState("22:00")
  const [hoursByDay, setHoursByDay] = useState<OperatingHours>(facility.operatingHours)
  const [regionCode, setRegionCode] = useState(facility.regionCode)
  const [lat, setLat] = useState(String(facility.location.lat))
  const [lng, setLng] = useState(String(facility.location.lng))
  const [status, setStatus] = useState<Facility["status"]>(facility.status)
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const editingTarget = useRef<string | null>(null)
  useEffect(() => {
    if (!field) { editingTarget.current = null; return }
    const target = `${facility.facilityId}:${field}`
    if (editingTarget.current === target) return
    editingTarget.current = target
    const h = firstHours(facility.operatingHours)
    setText(field === "name" ? facility.name : field === "address" ? facility.address : field === "parkingInfo" ? facility.parkingInfo : field === "description" ? facility.description : "")
    setOwnership(facility.ownership)
    setSports(facility.sports)
    setAmenities(facility.amenities)
    setOpen(h.open)
    setClose(h.close)
    setHoursByDay(facility.operatingHours)
    setRegionCode(facility.regionCode)
    setLat(String(facility.location.lat))
    setLng(String(facility.location.lng))
    setStatus(facility.status)
    setReason("")
  }, [field, facility])
  if (!field) return null
  const reasonPolicy = facilityReasonPolicy(field, status, reason)
  const patch = (): Partial<FacilityInput> => {
    switch (field) {
      case "name":
      case "address":
      case "parkingInfo":
      case "description":
        return { [field]: text.trim() }
      case "location":
        return { regionCode, regionLabel: REGIONS[regionCode].label, location: { lat: Number(lat), lng: Number(lng) } }
      case "ownership":
        return { ownership }
      case "sports":
        return { sports }
      case "amenities":
        return { amenities }
      case "status":
        return { status }
      case "operatingHours": {
        return { operatingHours: hoursByDay }
      }
    }
  }
  const submit = async () => {
    setBusy(true)
    try {
      const changeReason = reasonPolicy.value
      await api.owner.updateFacility(facility.facilityId, { ...patch(), ...(changeReason !== undefined ? { reason: changeReason } : {}) })
      toast(`${FIELD_LABEL[field]} 변경 완료 · 변경 이력에 남았어요`)
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const toggle = <T,>(arr: T[], v: T) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v])
  return (
    <Sheet visible onClose={onClose} title={`${FIELD_LABEL[field]} 수정`} footer={<Button full label="저장" busy={busy} disabled={(reasonPolicy.required && !reason.trim()) || (field === "location" && !validCoordinates(lat, lng))} onPress={submit} />}>
      {field === "name" || field === "address" || field === "parkingInfo" || field === "description" ? (
        <TextField label={FIELD_LABEL[field]} value={text} onChangeText={setText} multiline={field === "description"} />
      ) : field === "location" ? (
        <View>
          <LocationPicker
            address={facility.address}
            value={validCoordinates(lat, lng) ? { lat: Number(lat), lng: Number(lng) } : null}
            onChange={(p) => {
              setLat(String(Math.round(p.lat * 1e6) / 1e6))
              setLng(String(Math.round(p.lng * 1e6) / 1e6))
            }}
          />
          <OptionList options={Object.entries(REGIONS).map(([value, region]) => ({ value, label: region.label }))} value={regionCode} onChange={setRegionCode} />
          <TextField label="위도" value={lat} onChangeText={setLat} keyboardType="numbers-and-punctuation" placeholder="37.5446" />
          <TextField label="경도" value={lng} onChangeText={setLng} keyboardType="numbers-and-punctuation" placeholder="127.0447" />
          <Txt variant="caption" tone="secondary">시설의 실제 좌표를 입력해주세요. 저장한 위치가 지도와 거리 검색에 반영돼요.</Txt>
        </View>
      ) : field === "ownership" ? (
        <OptionList options={(["PRIVATE", "PUBLIC"] as const).map((o) => ({ value: o, label: OWNERSHIP_LABEL[o] }))} value={ownership} onChange={setOwnership} />
      ) : field === "status" ? (
        <OptionList
          options={[
            { value: "ACTIVE" as const, label: "운영 중", description: "소비자 앱에 보이고 예약을 받아요" },
            { value: "SUSPENDED" as const, label: "일시 중지", description: "소비자 앱 목록·검색에서 빠져요" },
          ]}
          value={status === "ACTIVE" || status === "SUSPENDED" ? status : null}
          onChange={(next) => {
            setStatus(next)
            if (next === "ACTIVE") setReason("")
          }}
        />
      ) : field === "sports" ? (
        <Row wrap gap={space.xs}>
          {Object.entries(SPORTS).map(([code, s]) => (
            <Chip key={code} label={s.label} selected={sports.includes(code)} onPress={() => setSports((x) => toggle(x, code))} />
          ))}
        </Row>
      ) : field === "amenities" ? (
        <View>
          {AMENITY_KEYS.map((k) => (
            <Checkbox key={k} label={AMENITY_LABELS[k]} checked={amenities.includes(k)} onChange={() => setAmenities((x) => toggle(x, k))} />
          ))}
        </View>
      ) : field === "operatingHours" ? (
        <View>
          <Row gap={space.sm}>
            <View style={{ flex: 1 }}>
              <TextField label="여는 시각" value={open} onChangeText={setOpen} placeholder="08:00" />
            </View>
            <View style={{ flex: 1 }}>
              <TextField label="닫는 시각" value={close} onChangeText={setClose} placeholder="22:00" />
            </View>
          </Row>
          <Button kind="secondary" label="위 시간을 모든 요일에 적용" onPress={() => {
            const next = {} as OperatingHours
            for (const k of DAY_KEYS) next[k] = { open: open.trim(), close: close.trim() }
            setHoursByDay(next)
          }} />
          <Button kind="ghost" label="매일 24시간 운영" onPress={() => {
            const next = {} as OperatingHours
            for (const k of DAY_KEYS) next[k] = { open: "00:00", close: "24:00" }
            setHoursByDay(next)
          }} />
          {DAY_KEYS.map((k) => (
            <View key={k} style={{ marginTop: space.sm }}>
              <Checkbox label={`${DAY_LABEL[k]}요일 휴무`} checked={!hoursByDay[k]} onChange={(closed) => setHoursByDay((h) => ({ ...h, [k]: closed ? null : { open: open.trim(), close: close.trim() } }))} />
              {hoursByDay[k] ? <Row gap={space.sm}>
                <View style={{ flex: 1 }}><TextField label={`${DAY_LABEL[k]}요일 시작`} value={hoursByDay[k]!.open} onChangeText={(value) => setHoursByDay((h) => ({ ...h, [k]: { ...h[k]!, open: value } }))} /></View>
                <View style={{ flex: 1 }}><TextField label={`${DAY_LABEL[k]}요일 종료`} value={hoursByDay[k]!.close} onChangeText={(value) => setHoursByDay((h) => ({ ...h, [k]: { ...h[k]!, close: value } }))} /></View>
              </Row> : null}
            </View>
          ))}
          <Txt variant="caption" tone="tertiary" style={{ marginTop: space.sm }}>
            이미 만든 슬롯은 그대로예요. 새 슬롯은 바뀐 운영시간 안에서만 만들어져요.
          </Txt>
        </View>
      ) : null}
      {reasonPolicy.required ? (
        <View style={{ marginTop: space.lg }}>
          <TextField label="변경 사유" value={reason} onChangeText={setReason} placeholder="예: 주차 대수 변경" hint="변경 전/후·사유·시각이 변경 이력에 남아요." />
        </View>
      ) : null}
    </Sheet>
  )
}

// ── 취소 규정 ────────────────────────────────────────────
export function PolicySheet({ visible, facilityId, policy, onClose, onDone }: { visible: boolean; facilityId: string; policy: OwnerPolicy | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [rules, setRules] = useState<{ hours: string; rate: string }[]>([])
  const [description, setDescription] = useState("")
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const editingPolicy = useRef<string | null>(null)
  useEffect(() => {
    if (!visible) { editingPolicy.current = null; return }
    if (visible && policy) {
      if (editingPolicy.current === facilityId) return
      editingPolicy.current = facilityId
      setRules(policy.rules.map((r) => ({ hours: String(r.hoursBeforeStart), rate: String(Math.round(r.refundRate * 100)) })))
      setDescription(policy.description)
      setReason("")
    }
  }, [visible, policy, facilityId])
  const submit = async () => {
    setBusy(true)
    try {
      await api.owner.updatePolicy(facilityId, {
        rules: rules.map((r) => ({ hoursBeforeStart: Number(r.hours), refundRate: Number(r.rate) / 100 })),
        description: description.trim(),
        reason: reason.trim(),
      })
      toast("취소 규정을 새 버전으로 저장했어요")
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible={visible} onClose={onClose} title="취소 규정" footer={<Button full label="새 버전으로 저장" busy={busy} disabled={!reason.trim() || !description.trim() || !rules.length} onPress={submit} />}>
      <Callout emoji="📜">이미 받은 예약은 예약 당시 버전의 규정을 따라요. 사업자 취소는 항상 전액 환불이에요.</Callout>
      <Txt variant="small" tone="secondary" style={{ marginTop: space.lg, marginBottom: space.sm }}>
        환불 규칙 (이용 시작 N시간 전까지 → 환불 %)
      </Txt>
      {rules.map((r, i) => (
        <Row key={i} gap={space.sm} align="flex-start">
          <View style={{ flex: 1 }}>
            <TextField label={`${i + 1}. 시간 전`} value={r.hours} keyboardType="number-pad" onChangeText={(v) => setRules((x) => x.map((y, j) => (j === i ? { ...y, hours: v } : y)))} />
          </View>
          <View style={{ flex: 1 }}>
            <TextField label="환불 %" value={r.rate} keyboardType="number-pad" onChangeText={(v) => setRules((x) => x.map((y, j) => (j === i ? { ...y, rate: v } : y)))} />
          </View>
          <Button kind="ghost" size="sm" label="삭제" onPress={() => setRules((x) => x.filter((_, j) => j !== i))} style={{ marginTop: 26 }} />
        </Row>
      ))}
      <Button kind="secondary" size="sm" label="규칙 추가" onPress={() => setRules((x) => [...x, { hours: "0", rate: "0" }])} />
      <View style={{ marginTop: space.lg }}>
        <TextField label="고객에게 보이는 설명" value={description} onChangeText={setDescription} placeholder="이용 24시간 전 전액 환불" />
        <TextField label="변경 사유" value={reason} onChangeText={setReason} placeholder="예: 우천 취소 기준 정리" />
      </View>
    </Sheet>
  )
}

// ── 새 시설 등록: 시설 → 공간 → 첫 슬롯 ──────────────────
export function NewFacilitySheet({ visible, onClose, onCreated }: { visible: boolean; onClose: () => void; onCreated: (facilityId: string) => void }) {
  const toast = useToast()
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [name, setName] = useState("")
  const [ownership, setOwnership] = useState<Facility["ownership"]>("PRIVATE")
  const [address, setAddress] = useState("")
  const [regionCode, setRegionCode] = useState<string | null>(null)
  const [lat, setLat] = useState("")
  const [lng, setLng] = useState("")
  const [sport, setSport] = useState<string | null>(null)
  const [open, setOpen] = useState("08:00")
  const [close, setClose] = useState("22:00")
  const [spaceName, setSpaceName] = useState("")
  const [capacity, setCapacity] = useState("")
  const [indoor, setIndoor] = useState<"in" | "out">("in")
  const [times, setTimes] = useState<Set<string>>(new Set(["18:00", "19:00", "20:00"]))
  const [price, setPrice] = useState("")
  const [busy, setBusy] = useState(false)
  const [attemptedStep, setAttemptedStep] = useState<1 | 2 | null>(null)
  // 열 때마다 빈 등록 폼으로(열려 있는 동안에는 초안 유지)
  if (useOpenEdge(visible)) {
    setStep(1)
    setName("")
    setAddress("")
    setRegionCode(null)
    setLat("")
    setLng("")
    setOwnership("PRIVATE")
    setOpen("08:00")
    setClose("22:00")
    setIndoor("in")
    setTimes(new Set(["18:00", "19:00", "20:00"]))
    setSport(null)
    setSpaceName("")
    setCapacity("")
    setPrice("")
    setAttemptedStep(null)
  }
  const step1Ok = !!name.trim() && !!address.trim() && !!regionCode && !!sport && validCoordinates(lat, lng)
  const step2Ok = !!spaceName.trim() && Number(capacity) > 0
  const advance = (next: 2 | 3) => {
    if (step === 1 && !step1Ok) {
      setAttemptedStep(1)
      return
    }
    if (step === 2 && !step2Ok) {
      setAttemptedStep(2)
      return
    }
    setAttemptedStep(null)
    setStep(next)
  }
  const message = facilityRegistrationMessage(step, attemptedStep, step1Ok, step2Ok)
  const submit = async () => {
    if (busy) return
    if (!step1Ok || !regionCode || !sport) {
      setStep(1)
      setAttemptedStep(1)
      return
    }
    if (!step2Ok) {
      setStep(2)
      setAttemptedStep(2)
      return
    }
    setAttemptedStep(null)
    setBusy(true)
    let createdId: string | null = null
    try {
      const hours = {} as OperatingHours
      for (const k of DAY_KEYS) hours[k] = { open: open.trim(), close: close.trim() }
      const region = REGIONS[regionCode]
      const f = await api.owner.createFacility({
        name: name.trim(),
        ownership,
        address: address.trim(),
        regionCode,
        regionLabel: region.label,
        location: { lat: Number(lat), lng: Number(lng) },
        sports: [sport],
        description: "",
        parkingInfo: "",
        amenities: [],
        imageKeys: [],
        externalBookingUrl: null,
        operatingHours: hours,
      })
      createdId = f.facilityId
      const sp = await api.owner.createSpace(f.facilityId, { name: spaceName.trim(), sport, capacity: Number(capacity), indoor: indoor === "in", attributes: {} })
      let made = 0
      if (times.size) {
        const today = todayIn(f.timezone)
        const p = Number(price.replace(/[^0-9]/g, ""))
        const r = await api.owner.generateSlots(sp.spaceId, { fromDate: today, toDate: addDays(today, 6), startTimes: [...times].sort(), durationMinutes: 60, price: price.trim() && p >= 0 ? { amount: p, currency: "KRW" } : null })
        made = r.created.length
      }
      toast(`시설을 등록했어요 · 슬롯 ${made}개`)
      onCreated(f.facilityId)
      onClose()
    } catch (e) {
      toast(errorMessage(e))
      if (createdId) {
        // 시설은 만들어졌으므로 그 시설로 이동(공간·슬롯은 이어서 추가)
        onCreated(createdId)
        onClose()
      }
    } finally {
      setBusy(false)
    }
  }
  const footer = (
    <View style={{ gap: space.sm }}>
      {message ? <Callout tone="orange">{message}</Callout> : null}
      {step === 1 ? (
        <Button full label="다음 · 공간" disabled={busy} onPress={() => advance(2)} />
      ) : step === 2 ? (
        <Row gap={space.sm}>
          <Button kind="secondary" label="이전" onPress={() => setStep(1)} />
          <Button label="다음 · 첫 슬롯" disabled={busy} onPress={() => advance(3)} style={{ flex: 1 }} />
        </Row>
      ) : (
        <Row gap={space.sm}>
          <Button kind="secondary" label="이전" onPress={() => setStep(2)} />
          <Button label="등록하기" busy={busy} onPress={submit} style={{ flex: 1 }} />
        </Row>
      )}
    </View>
  )
  const HOURS = Array.from({ length: 17 }, (_, i) => `${String(6 + i).padStart(2, "0")}:00`)
  return (
    <Sheet visible={visible} onClose={onClose} title={`새 시설 등록 · ${step}/3`} footer={footer}>
      {step === 1 ? (
        <>
          <TextField label="시설 이름" value={name} onChangeText={setName} placeholder="예: 성수 배드민턴 클럽" />
          <TextField label="주소" value={address} onChangeText={setAddress} placeholder="서울 성동구 …" />
          <Txt variant="small" tone="secondary" style={{ marginBottom: space.xs }}>
            지역
          </Txt>
          <OptionList options={Object.entries(REGIONS).map(([k, r]) => ({ value: k, label: r.label }))} value={regionCode} onChange={setRegionCode} />
          <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.md }}>
            주소로 위치를 찾고 지도에서 핀을 확인해주세요. 지도와 거리 검색에 사용돼요.
          </Txt>
          <LocationPicker
            key={address.trim() ? "with-address" : "empty"}
            address={address}
            value={validCoordinates(lat, lng) ? { lat: Number(lat), lng: Number(lng) } : null}
            onChange={(p) => {
              setLat(String(Math.round(p.lat * 1e6) / 1e6))
              setLng(String(Math.round(p.lng * 1e6) / 1e6))
            }}
          />
          <Row gap={space.sm}>
            <View style={{ flex: 1 }}><TextField label="위도" value={lat} onChangeText={setLat} keyboardType="numbers-and-punctuation" placeholder="37.5446" /></View>
            <View style={{ flex: 1 }}><TextField label="경도" value={lng} onChangeText={setLng} keyboardType="numbers-and-punctuation" placeholder="127.0447" /></View>
          </Row>
          <Txt variant="small" tone="secondary" style={{ marginBottom: space.sm }}>
            종목
          </Txt>
          <Row wrap gap={space.xs} style={{ marginBottom: space.md }}>
            {Object.entries(SPORTS).map(([code, s]) => (
              <Chip key={code} label={s.label} selected={sport === code} onPress={() => setSport(code)} />
            ))}
          </Row>
          <OptionList options={(["PRIVATE", "PUBLIC"] as const).map((o) => ({ value: o, label: OWNERSHIP_LABEL[o] }))} value={ownership} onChange={setOwnership} />
          <Row gap={space.sm} style={{ marginTop: space.md }}>
            <View style={{ flex: 1 }}>
              <TextField label="여는 시각(매일)" value={open} onChangeText={setOpen} />
            </View>
            <View style={{ flex: 1 }}>
              <TextField label="닫는 시각" value={close} onChangeText={setClose} />
            </View>
          </Row>
        </>
      ) : step === 2 ? (
        <>
          <TextField label="공간 이름" value={spaceName} onChangeText={setSpaceName} placeholder="예: 코트 1" />
          <TextField label="최대 인원" value={capacity} onChangeText={setCapacity} keyboardType="number-pad" placeholder="4" />
          <OptionList
            options={[
              { value: "in" as const, label: "실내" },
              { value: "out" as const, label: "실외" },
            ]}
            value={indoor}
            onChange={setIndoor}
          />
        </>
      ) : (
        <>
          <Txt variant="small" tone="secondary" style={{ marginBottom: space.sm }}>
            오늘부터 7일 · 60분 슬롯 시작 시각 {times.size ? `· ${times.size}개` : "(선택 안 하면 슬롯 없이 등록)"}
          </Txt>
          <Row wrap gap={space.xs}>
            {HOURS.map((h) => (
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
          <View style={{ marginTop: space.lg }}>
            <TextField label="가격(원)" value={price} onChangeText={setPrice} keyboardType="number-pad" placeholder="비우면 가격 없이 생성" hint={price.trim() ? `${won(Number(price.replace(/[^0-9]/g, "")))} / 60분` : undefined} />
          </View>
        </>
      )}
    </Sheet>
  )
}

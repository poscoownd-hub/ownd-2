// 공간 페이지(스택): 공간 속성 보기·편집(사유 → 변경 이력). id="new"면 공간 추가.
// 가격·슬롯은 여기서 다루지 않는다(예약 > 시간표에만). 시간표로 가는 링크 행만 둔다.
import { useState } from "react"
import { View } from "react-native"
import { useLocalSearchParams } from "expo-router"
import { useRouter } from "../../lib/navigation"
import { ChevronLeft, CircleDot, Home, Layers, Tag as TagIcon, Users } from "lucide-react-native"
import type { Space, SpaceInput } from "@ownd/core/contract"
import { SPORTS, sportLabel } from "@ownd/core/contract"
import {
  Button,
  Chip,
  ListRow,
  OptionList,
  PAGE_PADDING,
  Property,
  PropertyList,
  Row,
  SPACE_STATUS_TAG,
  Screen,
  Sheet,
  StatusTag,
  TextField,
  TopBar,
  Txt,
  space,
  useToast,
  useChangeEdge,
} from "@ownd/ui"
import { QueryState } from "../../components/QueryState"
import { OwnerEmptyState, OwnerPageHeader } from "../../components/OwnerInlineContent"
import { api, errorMessage } from "../../lib/api"
import { useFacilities } from "../../lib/facilities"
import { attributesText, sportEmoji } from "../../lib/labels"
import { useApi } from "../../lib/useApi"

type Field = "name" | "sport" | "capacity" | "indoor" | "status" | "attributes"
const LABEL: Record<Field, string> = { name: "이름", sport: "종목", capacity: "최대 인원", indoor: "실내/실외", status: "운영 상태", attributes: "속성" }

/** "surface=인조잔디\nformat=6:6" ↔ 속성 JSON */
function attrsToText(a: Space["attributes"]): string {
  return Object.entries(a)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n")
}
function textToAttrs(t: string): Space["attributes"] {
  const out: Space["attributes"] = {}
  for (const line of t.split("\n")) {
    const i = line.indexOf("=")
    if (i <= 0) continue
    const k = line.slice(0, i).trim()
    const v = line.slice(i + 1).trim()
    if (k) out[k] = v
  }
  return out
}

export default function SpacePage() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const router = useRouter()
  const { current } = useFacilities()
  const fid = current?.facilityId ?? null
  const isNew = id === "new"
  const spaces = useApi(fid && !isNew ? () => api.owner.spaces(fid) : null, ["owner-spaces", fid])
  const back = () => (router.canGoBack() ? router.back() : router.replace("/facility"))
  return (
    <Screen header={<TopBar title={isNew ? "공간 추가" : "공간"} onBack={back} backIcon={ChevronLeft} />} onRefresh={isNew ? undefined : spaces.refresh} refreshing={spaces.refreshing}>
      {isNew ? (
        fid ? <NewSpace facilityId={fid} defaultSport={current?.sports[0] ?? null} onCreated={back} /> : null
      ) : (
        <QueryState q={spaces}>
          {(d) => {
            const sp = d.items.find((x) => x.spaceId === id)
            return sp ? <SpaceBody sp={sp} reload={spaces.reload} /> : <OwnerEmptyState emoji="🧱" title="공간을 찾을 수 없어요" description="다른 시설의 공간일 수 있어요. 시설을 전환해 보세요." />
          }}
        </QueryState>
      )}
    </Screen>
  )
}

function SpaceBody({ sp, reload }: { sp: Space; reload: () => void }) {
  const router = useRouter()
  const [field, setField] = useState<Field | null>(null)
  return (
    <>
      <OwnerPageHeader emoji={sportEmoji(sp.sport)} title={sp.name} description="속성을 누르면 바꿀 수 있어요. 변경은 사유와 함께 시설 변경 이력에 남아요." />
      <PropertyList>
        <Property icon={TagIcon} label="이름" onPress={() => setField("name")}>{sp.name}</Property>
        <Property icon={Layers} label="종목" onPress={() => setField("sport")}>{sportLabel(sp.sport)}</Property>
        <Property icon={Users} label="최대 인원" onPress={() => setField("capacity")}>{`${sp.capacity}명`}</Property>
        <Property icon={Home} label="실내/실외" onPress={() => setField("indoor")}>{sp.indoor ? "실내" : "실외"}</Property>
        <Property icon={CircleDot} label="운영 상태" onPress={() => setField("status")}>
          <StatusTag map={SPACE_STATUS_TAG} value={sp.status} />
        </Property>
        <Property icon={Layers} label="속성" onPress={() => setField("attributes")}>
          {attributesText(sp.attributes) || "없음"}
        </Property>
      </PropertyList>
      <ListRow emoji="🗓️" title="이 공간의 시간표" subtitle="슬롯·가격·차단은 예약 탭 시간표에서 바꿔요" chevron onPress={() => router.navigate({ pathname: "/bookings", params: { view: "schedule" } })} />
      <SpaceFieldSheet field={field} sp={sp} onClose={() => setField(null)} onDone={reload} />
    </>
  )
}

function SpaceFieldSheet({ field, sp, onClose, onDone }: { field: Field | null; sp: Space; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [text, setText] = useState("")
  const [sport, setSport] = useState(sp.sport)
  const [indoor, setIndoor] = useState<"in" | "out">(sp.indoor ? "in" : "out")
  const [status, setStatus] = useState<Space["status"]>(sp.status)
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  // 편집할 항목(공간·필드)이 바뀔 때만 원본으로 초기화 — 편집 중 동기화로 공간을 다시 받아도 초안 유지
  if (useChangeEdge(field ? `${sp.spaceId}:${field}` : null) && field) {
    setText(field === "name" ? sp.name : field === "capacity" ? String(sp.capacity) : field === "attributes" ? attrsToText(sp.attributes) : "")
    setSport(sp.sport)
    setIndoor(sp.indoor ? "in" : "out")
    setStatus(sp.status)
    setReason("")
  }
  if (!field) return null
  const patch = (): Partial<SpaceInput> => {
    switch (field) {
      case "name":
        return { name: text.trim() }
      case "capacity":
        return { capacity: Number(text) }
      case "attributes":
        return { attributes: textToAttrs(text) }
      case "sport":
        return { sport }
      case "indoor":
        return { indoor: indoor === "in" }
      case "status":
        return { status }
    }
  }
  const submit = async () => {
    setBusy(true)
    try {
      await api.owner.updateSpace(sp.spaceId, { ...patch(), reason: reason.trim() })
      toast(`${LABEL[field]} 변경 완료 · 변경 이력에 남았어요`)
      onDone()
      onClose()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Sheet visible onClose={onClose} title={`${LABEL[field]} 수정`} footer={<Button full label="저장" busy={busy} disabled={!reason.trim()} onPress={submit} />}>
      {field === "name" ? <TextField label="이름" value={text} onChangeText={setText} /> : null}
      {field === "capacity" ? <TextField label="최대 인원" value={text} onChangeText={setText} keyboardType="number-pad" /> : null}
      {field === "attributes" ? <TextField label="속성 (한 줄에 이름=값)" value={text} onChangeText={setText} multiline placeholder={"surface=인조잔디\nformat=6:6"} autoCapitalize="none" /> : null}
      {field === "sport" ? (
        <Row wrap gap={space.xs}>
          {Object.entries(SPORTS).map(([code, s]) => (
            <Chip key={code} label={s.label} selected={sport === code} onPress={() => setSport(code)} />
          ))}
        </Row>
      ) : null}
      {field === "indoor" ? (
        <OptionList options={[{ value: "in" as const, label: "실내" }, { value: "out" as const, label: "실외" }]} value={indoor} onChange={setIndoor} />
      ) : null}
      {field === "status" ? (
        <OptionList
          options={[
            { value: "ACTIVE" as const, label: "운영 중" },
            { value: "INACTIVE" as const, label: "운영 안 함", description: "이 공간의 슬롯이 예약을 받지 않아요" },
          ]}
          value={status}
          onChange={setStatus}
        />
      ) : null}
      <View style={{ marginTop: space.lg }}>
        <TextField label="변경 사유" value={reason} onChangeText={setReason} placeholder="예: 인조잔디 교체" />
      </View>
    </Sheet>
  )
}

function NewSpace({ facilityId, defaultSport, onCreated }: { facilityId: string; defaultSport: string | null; onCreated: () => void }) {
  const toast = useToast()
  const [name, setName] = useState("")
  const [sport, setSport] = useState<string | null>(defaultSport)
  const [capacity, setCapacity] = useState("")
  const [indoor, setIndoor] = useState<"in" | "out">("in")
  const [attrs, setAttrs] = useState("")
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!sport) return
    setBusy(true)
    try {
      await api.owner.createSpace(facilityId, { name: name.trim(), sport, capacity: Number(capacity), indoor: indoor === "in", attributes: textToAttrs(attrs) })
      toast("공간을 추가했어요 · 예약 탭에서 슬롯을 만들어요")
      onCreated()
    } catch (e) {
      toast(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <OwnerPageHeader emoji={sport ? sportEmoji(sport) : "🧱"} title="새 공간" description="공간 = 한 번에 대관하는 단위(코트·구장·룸)" />
      <TextField label="이름" value={name} onChangeText={setName} placeholder="예: 풋살장 C" />
      <Txt variant="small" tone="secondary" style={{ marginBottom: space.sm }}>
        종목
      </Txt>
      <Row wrap gap={space.xs} style={{ marginBottom: space.md }}>
        {Object.entries(SPORTS).map(([code, s]) => (
          <Chip key={code} label={s.label} selected={sport === code} onPress={() => setSport(code)} />
        ))}
      </Row>
      <TextField label="최대 인원" value={capacity} onChangeText={setCapacity} keyboardType="number-pad" placeholder="12" />
      <OptionList options={[{ value: "in" as const, label: "실내" }, { value: "out" as const, label: "실외" }]} value={indoor} onChange={setIndoor} />
      <View style={{ marginTop: space.md }}>
        <TextField label="속성 (선택, 한 줄에 이름=값)" value={attrs} onChangeText={setAttrs} multiline placeholder={"surface=인조잔디"} autoCapitalize="none" />
      </View>
      <View style={{ paddingBottom: PAGE_PADDING }}>
        <Button full label="공간 추가" busy={busy} disabled={!name.trim() || !sport || !(Number(capacity) > 0)} onPress={submit} />
      </View>
    </>
  )
}

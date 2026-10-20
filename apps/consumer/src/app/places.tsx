// 공공·민간 운동 시설 통합 찾기(v3).
// 종목·지역으로 오운디 예약 가능 시설(DIRECT_SLOT)과 외부 기관 자원(공유누리·체육시설업 현황)을 함께 본다.
// 외부 자원은 "어디서 예약하는지"만 안내한다 — 오운디 예약·확정이 아니다.
import { useState } from "react"
import { ScrollView, View } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft, List, Map as MapIcon } from "lucide-react-native"
import type { ListingKind, PlaceSummary } from "@ownd/core/contract"
import { REGIONS, REGION_LEGAL_CODES, SPORTS } from "@ownd/core/contract"
import { Callout, Chip, Divider, EmptyState, ErrorState, LoadingState, PAGE_PADDING, PageHeader, Property, Row, Screen, Tag, TextField, Toggle, TopBar, Txt, ViewTabs, space } from "@ownd/ui"
import { PlaceRow } from "../components/PlaceRow"
import { PlacesMap } from "../components/PlacesMap"
import { openFacility, param } from "../components/nav"
import { api, errorMessage, isUnreachable } from "../lib/api"
import { dateTimeLabel } from "../lib/format"
import { SPORT_EMOJI } from "../lib/labels"
import { locateMe } from "../lib/location"
import { useApi } from "../lib/useApi"

const DEFAULT_REGION = "INCHEON_YEONSU"
/** 외부 공공 데이터가 연결된 지역을 앞에(선택 칩이 화면 밖으로 밀리지 않게) */
const REGION_ORDER = Object.keys(REGIONS).sort((a, b) => Number(!!REGION_LEGAL_CODES[b]) - Number(!!REGION_LEGAL_CODES[a]))

export default function Places() {
  const p = useLocalSearchParams()
  const [region, setRegion] = useState<string>(param(p.region) ?? DEFAULT_REGION)
  const [sport, setSport] = useState<string | null>(param(p.sport))
  const [kind, setKind] = useState<ListingKind>("FACILITY")
  const [view, setView] = useState<"LIST" | "MAP">("LIST")
  const [q, setQ] = useState("")
  const [submittedQ, setSubmittedQ] = useState("")
  // 거리 기준: 내 위치(버튼으로 켤 때만, expo-location) → 없으면 지역 중심
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null)
  const [locating, setLocating] = useState(false)
  const [locError, setLocError] = useState<string | null>(null)
  const center = me ?? REGIONS[region]?.center ?? REGIONS[DEFAULT_REGION]!.center
  const searchRegion = me ? undefined : region
  const radiusKm = me ? 5 : undefined
  const res = useApi(
    () => api.places({ region: searchRegion, sport: sport ?? undefined, kind, q: submittedQ || undefined, lat: center.lat, lng: center.lng, radiusKm }),
    ["places", searchRegion, sport, kind, submittedQ, center.lat, center.lng, radiusKm],
  )
  const toggleMe = async () => {
    if (me) return setMe(null)
    setLocating(true)
    setLocError(null)
    const r = await locateMe()
    setLocating(false)
    if (r.ok) setMe(r.point)
    else setLocError(r.reason)
  }
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"))
  const open = (pl: PlaceSummary) => {
    if (pl.kind === "OWND_FACILITY") openFacility(pl.id, { channel: "DIRECT" })
    else router.push({ pathname: "/place/[id]", params: { id: pl.id } })
  }
  const items = res.data?.items ?? []
  const ownCount = items.filter((i) => i.kind === "OWND_FACILITY").length

  return (
    <Screen header={<TopBar title="공공·민간 운동 시설" onBack={back} backIcon={ChevronLeft} />} refreshing={res.refreshing} onRefresh={res.refresh}>
      <PageHeader emoji="🗺️" title="운동 시설 찾기" description="오운디에서 바로 예약되는 곳과, 기관 사이트에서 예약하는 공공·민간 시설을 함께 보여드려요." />

      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -PAGE_PADDING }} contentContainerStyle={{ gap: space.xs + 2, paddingHorizontal: PAGE_PADDING }}>
        {REGION_ORDER.map((code) => (
          <Chip key={code} label={REGION_LEGAL_CODES[code] ? `${REGIONS[code]!.label} · 공공 데이터` : REGIONS[code]!.label} selected={region === code} onPress={() => setRegion(code)} />
        ))}
      </ScrollView>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -PAGE_PADDING, marginTop: space.sm }} contentContainerStyle={{ gap: space.xs + 2, paddingHorizontal: PAGE_PADDING }}>
        <Chip label="전체 종목" selected={!sport} onPress={() => setSport(null)} />
        {Object.entries(SPORTS).map(([code, s]) => (
          <Chip key={code} label={`${SPORT_EMOJI[code] ?? ""} ${s.label}`} selected={sport === code} onPress={() => setSport(code)} />
        ))}
      </ScrollView>
      <Row gap={space.xs + 2} style={{ marginTop: space.sm }}>
        <Chip label={locating ? "위치 확인 중…" : me ? "📍 내 주변 5km · 끄기" : "📍 내 위치 기준 거리"} selected={!!me} onPress={() => void toggleMe()} />
      </Row>
      {locError ? (
        <Txt variant="caption" tone="danger" style={{ marginTop: space.xs }}>
          {locError}
        </Txt>
      ) : null}
      <View style={{ marginTop: space.md }}>
        <TextField placeholder="시설·강좌 이름으로 찾기" value={q} onChangeText={setQ} onSubmitEditing={() => setSubmittedQ(q.trim())} returnKeyType="search" />
      </View>

      <ViewTabs
        value={kind}
        onChange={setKind}
        views={[
          { key: "FACILITY", label: "시설" },
          { key: "PROGRAM", label: "운동 강좌" },
          { key: "PARKING", label: "공유 주차장" },
        ]}
      />
      {kind !== "PARKING" ? (
        <Row gap={space.lg} style={{ marginBottom: space.sm }}>
          <ViewTabSmall value={view} onChange={setView} />
        </Row>
      ) : null}

      {res.loading ? <LoadingState /> : null}
      {res.error ? <ErrorState offline={isUnreachable(res.error)} message={errorMessage(res.error)} onRetry={res.reload} /> : null}
      {res.data && !res.data.regionSupported ? <Callout emoji="📍" tone="yellow">이 지역은 아직 외부 공공 데이터를 연결하지 않았어요. 오운디 예약 시설만 보여요.</Callout> : null}

      {res.data && !items.length ? (
        <EmptyState
          emoji="🔍"
          title="조건에 맞는 곳이 없어요"
          description={res.data.sources.every((s) => s.listings === 0) ? "외부 공공 데이터를 아직 불러오지 않았어요(수집 전 또는 키 미설정). 오운디 예약 시설만 검색돼요." : "종목이나 이름 조건을 바꿔보세요."}
        />
      ) : null}

      {res.data && view === "MAP" && kind !== "PARKING" ? <PlacesMap places={items} fallbackCenter={center} userLocation={me} onOpen={open} /> : null}
      {items.length && (view === "LIST" || kind === "PARKING") ? (
        <View>
          {kind === "FACILITY" && ownCount ? (
            <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.xs }}>
              오운디 예약 {ownCount}곳 · 외부 기관 {items.length - ownCount}곳
            </Txt>
          ) : null}
          {items.map((pl, i) => (
            <View key={`${pl.kind}:${pl.id}`}>
              {i ? <Divider /> : null}
              <PlaceRow place={pl} onPress={() => open(pl)} />
            </View>
          ))}
        </View>
      ) : null}

      {res.data ? (
        <View style={{ marginTop: space.xl }}>
          <Toggle title="데이터 출처와 확인 시각">
            {res.data.sources.map((s) => (
              <Property key={s.source} label={s.sourceLabel}>
                <Row wrap gap={space.xs}>
                  <Txt variant="small">{s.listings}건</Txt>
                  <Tag label={s.lastFetchedAt ? `확인 ${dateTimeLabel(s.lastFetchedAt)}` : "아직 불러오지 않음"} tone={s.lastFetchedAt ? "green" : "gray"} />
                  {s.lastRunStatus === "NOT_CONFIGURED" ? <Tag label="키 미설정" tone="gray" /> : s.lastRunStatus === "FAILED" ? <Tag label="최근 수집 실패" tone="red" /> : null}
                </Row>
              </Property>
            ))}
            <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
              오운디 예약 시설은 실시간 예약 가능 시간을, 외부 시설은 기관이 공개한 목록·등록 현황을 보여줘요. 외부 시설의 빈자리·예약 확정은 기관 사이트에서 확인해야 해요.
            </Txt>
          </Toggle>
        </View>
      ) : null}
    </Screen>
  )
}

function ViewTabSmall({ value, onChange }: { value: "LIST" | "MAP"; onChange: (v: "LIST" | "MAP") => void }) {
  return (
    <Row gap={space.xs + 2}>
      <Chip icon={List} label="목록" selected={value === "LIST"} onPress={() => onChange("LIST")} />
      <Chip icon={MapIcon} label="지도" selected={value === "MAP"} onPress={() => onChange("MAP")} />
    </Row>
  )
}

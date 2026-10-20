import { useRef, useState } from "react"
import { Pressable, TextInput, View } from "react-native"
import { router } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, EmptyState, ErrorState, KakaoMap, LoadingState, Screen, TopBar, Txt, useToast, space, type KakaoMapHandle, type KakaoPlaceResult } from "@ownd/ui"
import type { SchoolReservation } from "@ownd/core/contract"
import { REGIONS } from "@ownd/core/contract"
import { SCHOOL_FACILITY_OPTIONS } from "@ownd/core/domain/schools.ts"
import { api, errorMessage } from "../lib/api"
import { useKakaoMapConfig } from "../lib/maps"
import { useSession } from "../lib/session"

const fieldStyle = {
  borderWidth: 1,
  borderColor: "#DDDDDD",
  borderRadius: 10,
  paddingHorizontal: 12,
  paddingVertical: 12,
  fontSize: 15,
  color: "#111111",
  backgroundColor: "#FFFFFF",
} as const

const SCHOOL_SEARCH_CENTER = REGIONS.INCHEON_YEONSU!.center
const KAKAO_SCHOOL_CATEGORY = "SC4"
type SelectedSchool = { id: string; name: string; address: string }

export default function SchoolBooking() {
  const session = useSession()
  const toast = useToast()
  const mapConfig = useKakaoMapConfig()
  const map = useRef<KakaoMapHandle>(null)
  const [mapReady, setMapReady] = useState(false)
  const [mapError, setMapError] = useState<string | null>(null)
  const [mapRevision, setMapRevision] = useState(0)
  const [schoolQuery, setSchoolQuery] = useState("")
  const [schoolResults, setSchoolResults] = useState<KakaoPlaceResult[]>([])
  const [schoolSearchError, setSchoolSearchError] = useState<string | null>(null)
  const [schoolSearching, setSchoolSearching] = useState(false)
  const [hasSearched, setHasSearched] = useState(false)
  const [selectedSchool, setSelectedSchool] = useState<SelectedSchool | null>(null)
  const [facilityNames, setFacilityNames] = useState<string[]>([])
  const [date, setDate] = useState("")
  const [startTime, setStartTime] = useState("")
  const [endTime, setEndTime] = useState("")
  const [purpose, setPurpose] = useState("")
  const [userName, setUserName] = useState("")
  const [userPhone, setUserPhone] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)
  const [submitted, setSubmitted] = useState<SchoolReservation | null>(null)

  const schoolMarkers = schoolResults.map((place) => ({
    id: place.id,
    lat: place.lat,
    lng: place.lng,
    title: place.name,
    tone: "muted" as const,
  }))

  const searchSchools = async () => {
    const query = schoolQuery.trim()
    if (!query) { setSchoolSearchError("학교명 또는 주소를 입력해주세요."); return }
    if (!mapReady || mapError || !map.current) {
      setSchoolSearchError(mapError ?? mapConfig.reason ?? "카카오 학교 검색을 연결하는 중이에요.")
      return
    }
    setSchoolSearching(true)
    setSchoolSearchError(null)
    setHasSearched(true)
    try {
      setSchoolResults(await map.current.searchKeywordPlaces(query, KAKAO_SCHOOL_CATEGORY))
    } catch (error) {
      setSchoolResults([])
      setSchoolSearchError(errorMessage(error))
    } finally {
      setSchoolSearching(false)
    }
  }

  const changeSchoolQuery = (value: string) => {
    setSchoolQuery(value)
    setSchoolResults([])
    setSchoolSearchError(null)
    setHasSearched(false)
    setSelectedSchool(null)
    setFacilityNames([])
  }
  const chooseSchool = (place: KakaoPlaceResult) => {
    const address = place.roadAddress ?? place.lotAddress ?? place.address
    if (!address) { toast("주소가 확인되는 학교를 선택해주세요."); return }
    setSelectedSchool({ id: place.id, name: place.name, address })
    setSchoolQuery(place.name)
    setMapReady(false)
    setFacilityNames([])
  }
  const resetSchool = () => {
    setSelectedSchool(null)
    setSchoolResults([])
    setSchoolSearchError(null)
    setHasSearched(false)
    setMapReady(false)
    setFacilityNames([])
  }
  const chooseSchoolMarker = (id: string) => {
    const place = schoolResults.find((item) => item.id === id)
    if (place) chooseSchool(place)
  }
  const toggleFacility = (name: string) => {
    setFacilityNames((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name])
  }
  const retryMap = () => {
    setMapReady(false)
    setMapError(null)
    setMapRevision((current) => current + 1)
  }

  const submit = async () => {
    if (!selectedSchool) { toast("학교를 검색해 선택해주세요."); return }
    if (!facilityNames.length) { toast("문의할 시설을 하나 이상 선택해주세요."); return }
    if (!date || !startTime || !endTime || !purpose.trim() || !userName.trim() || !userPhone.trim()) {
      toast("필수 항목을 모두 입력해주세요.")
      return
    }
    setBusy(true)
    try {
      const result = await api.createSchoolReservation({
        schoolId: selectedSchool.id,
        schoolName: selectedSchool.name,
        schoolAddress: selectedSchool.address,
        facilityNames,
        date: date as `${number}-${number}-${number}`,
        startTime,
        endTime,
        purpose: purpose.trim(),
        userName: userName.trim(),
        userPhone: userPhone.trim(),
        message: message.trim(),
      })
      setSubmitted(result)
    } catch (error) {
      toast(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Screen header={<TopBar onBack={() => router.back()} backIcon={ChevronLeft} title="학교 시설 예약 문의" />}>
      {!session ? (
        <EmptyState title="로그인 후 문의할 수 있어요" description="로그인하고 다시 시도해주세요." />
      ) : submitted ? (
        <View style={{ gap: space.md, paddingTop: space.md }}>
          <Txt variant="pageTitle">예약 문의를 접수했어요</Txt>
          <Txt tone="secondary">이 접수는 예약 확정이 아니에요. 학교 시설 담당자의 이용 가능 여부 확인이 필요합니다.</Txt>
          <View style={{ padding: space.md, borderRadius: 12, backgroundColor: "#F4F4F4", gap: space.xs }}>
            <Txt variant="caption" tone="secondary">접수 번호</Txt>
            <Txt>{submitted.reservationId}</Txt>
            <Txt variant="caption" tone="secondary">상태 · {submitted.status}</Txt>
          </View>
          <Button label="홈으로 돌아가기" onPress={() => router.replace("/")} />
        </View>
      ) : (
        <View style={{ gap: space.md, paddingBottom: space.xl }}>
          <Txt variant="pageTitle">학교 시설 이용을 문의해보세요</Txt>
          <Txt variant="caption" tone="secondary">검색 결과는 학교 위치 참고용이에요. 실제 예약 가능 여부와 이용 조건은 학교 확인이 필요합니다.</Txt>

          {!selectedSchool ? (
            <>
              {mapConfig.state === "loading" ? (
                <LoadingState label="학교 지도 연결 중" />
              ) : mapConfig.state === "ready" && mapConfig.apiKey ? (
                <View style={{ gap: space.xs }}>
                  <KakaoMap
                    key={mapRevision}
                    ref={map}
                    apiKey={mapConfig.apiKey}
                    origin={mapConfig.origin}
                    center={SCHOOL_SEARCH_CENTER}
                    markers={schoolMarkers}
                    level={6}
                    height={240}
                    onReady={() => { setMapReady(true); setMapError(null) }}
                    onError={(error) => { setMapReady(false); setMapError(error) }}
                    onMarkerPress={chooseSchoolMarker}
                  />
                  {mapError ? <ErrorState message={mapError} onRetry={retryMap} /> : null}
                </View>
              ) : (
                <ErrorState message={mapConfig.reason ?? "카카오 학교 검색을 사용할 수 없어요."} />
              )}
              <Txt variant="caption" tone="secondary">검색 결과는 지도 핀과 목록에 함께 표시돼요. 핀이나 목록을 누르면 학교를 선택합니다.</Txt>
            </>
          ) : null}

          <View style={{ gap: space.xs }}>
            <Txt variant="caption">{selectedSchool ? "선택된 학교" : "학교 검색 *"}</Txt>
            <View style={{ flexDirection: "row", gap: space.xs, alignItems: "center" }}>
              <TextInput
                value={selectedSchool?.name ?? schoolQuery}
                onChangeText={changeSchoolQuery}
                onSubmitEditing={() => { if (!selectedSchool) void searchSchools() }}
                returnKeyType="search"
                editable={!selectedSchool && !schoolSearching}
                placeholder="학교명 또는 주소"
                style={{ ...fieldStyle, flex: 1, minWidth: 0, backgroundColor: selectedSchool ? "#F4F4F4" : fieldStyle.backgroundColor }}
              />
              <Button
                label={selectedSchool ? "변경" : "검색"}
                size="md"
                busy={schoolSearching}
                disabled={schoolSearching || (!selectedSchool && (!mapReady || !!mapError || !schoolQuery.trim()))}
                onPress={() => selectedSchool ? resetSchool() : void searchSchools()}
              />
            </View>
            {!selectedSchool ? (
              <>
                {schoolSearchError ? <Txt variant="caption" tone="danger">{schoolSearchError}</Txt> : null}
                {schoolSearching ? <LoadingState label="카카오 학교 검색 중" /> : null}
                {hasSearched && !schoolSearching && !schoolResults.length && !schoolSearchError ? <EmptyState title="검색 결과가 없어요" description="학교명이나 주소를 바꿔 다시 검색해주세요." /> : null}
                {schoolResults.map((place) => (
                  <Pressable key={place.id} accessibilityRole="button" onPress={() => chooseSchool(place)} style={{ padding: 12, borderRadius: 10, backgroundColor: "#F4F4F4", gap: 3 }}>
                    <Txt>{place.name}</Txt>
                    <Txt variant="caption" tone="secondary">{place.roadAddress ?? place.lotAddress ?? place.address}</Txt>
                  </Pressable>
                ))}
              </>
            ) : null}
          </View>

          {selectedSchool ? (
            <View style={{ gap: space.sm }}>
              <Txt variant="caption">문의할 희망 시설 선택 *</Txt>
              <Txt variant="caption" tone="secondary">실제 보유·대관 가능 여부는 검색 결과에 포함되지 않으며 학교 확인이 필요합니다.</Txt>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.xs }}>
                {SCHOOL_FACILITY_OPTIONS.map((name) => {
                  const selected = facilityNames.includes(name)
                  return <Pressable key={name} onPress={() => toggleFacility(name)} accessibilityRole="checkbox" accessibilityState={{ checked: selected }} style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, backgroundColor: selected ? "#111111" : "#F1F1F1" }}><Txt variant="caption" style={{ color: selected ? "#FFFFFF" : "#333333" }}>{name}</Txt></Pressable>
                })}
              </View>
            </View>
          ) : null}

          <View style={{ gap: space.xs }}>
            <Txt variant="caption">희망 날짜 (YYYY-MM-DD) *</Txt>
            <TextInput value={date} onChangeText={setDate} placeholder="YYYY-MM-DD" maxLength={10} keyboardType="numbers-and-punctuation" style={fieldStyle} />
          </View>
          <View style={{ flexDirection: "row", gap: space.sm }}>
            <View style={{ flex: 1, gap: space.xs }}>
              <Txt variant="caption">시작 시간 *</Txt>
              <TextInput value={startTime} onChangeText={setStartTime} placeholder="18:00" maxLength={5} keyboardType="numbers-and-punctuation" style={fieldStyle} />
            </View>
            <View style={{ flex: 1, gap: space.xs }}>
              <Txt variant="caption">종료 시간 *</Txt>
              <TextInput value={endTime} onChangeText={setEndTime} placeholder="20:00" maxLength={5} keyboardType="numbers-and-punctuation" style={fieldStyle} />
            </View>
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">사용 목적 *</Txt>
            <TextInput value={purpose} onChangeText={setPurpose} placeholder="예: 동호회 운동" maxLength={160} style={fieldStyle} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">신청자 이름 *</Txt>
            <TextInput value={userName} onChangeText={setUserName} placeholder="이름" maxLength={40} style={fieldStyle} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">연락처 *</Txt>
            <TextInput value={userPhone} onChangeText={setUserPhone} placeholder="010-1234-5678" maxLength={20} keyboardType="phone-pad" style={fieldStyle} />
          </View>
          <View style={{ gap: space.xs }}>
            <Txt variant="caption">추가 요청사항</Txt>
            <TextInput value={message} onChangeText={setMessage} placeholder="학교에 전달할 내용을 적어주세요" maxLength={500} multiline textAlignVertical="top" style={{ ...fieldStyle, minHeight: 92 }} />
          </View>
          <Button label="예약 문의 접수" busy={busy} disabled={busy} onPress={() => void submit()} />
        </View>
      )}
    </Screen>
  )
}

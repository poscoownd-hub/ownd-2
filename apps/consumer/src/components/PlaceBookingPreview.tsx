// 민간 검색 장소의 시설 상세·예약 UI. 공공 장소에는 사용하지 않으며 실제 예약 API는 호출하지 않는다.
import { useMemo, useReducer, type ReactNode } from "react"
import { View, type ViewStyle } from "react-native"
import { ChevronLeft, MapPin, Minus, Plus, Users } from "lucide-react-native"
import { Button, Callout, Chip, Property, PropertyList, Row, Screen, Section, Tag, Toggle, TopBar, Touchable, Txt, color, radius, space, PAGE_PADDING } from "@ownd/ui"
import { DateStrip } from "./DateStrip"
import { monthDay, nextDates, weekdayLabel } from "../lib/format"
import { initialPreview, previewReducer } from "../lib/bookingPreview"

const TIMES = Array.from({ length: 14 }, (_, i) => `${String(i + 9).padStart(2, "0")}:00`)
const partyControl: ViewStyle = { width: 36, height: 36, borderRadius: radius.control, borderWidth: 1, borderColor: color.borderStrong, alignItems: "center", justifyContent: "center" }

export function PlaceBookingPreview({ name, category, address, source, onClose, children, contact }: {
  name: string; category: string; address: string; source: string; onClose: () => void
  children?: ReactNode; contact?: ReactNode
}) {
  // 다음 날부터의 예시 시간표. 실제 운영시간·빈자리·시설 정원을 의미하지 않는다.
  const dates = useMemo(() => nextDates("Asia/Seoul", 15).slice(1), [])
  const [state, dispatch] = useReducer(previewReducer, dates[0], initialPreview)
  const summary = `${monthDay(state.date)} (${weekdayLabel(state.date)})${state.time ? ` ${state.time} – ${String(Number(state.time.slice(0, 2)) + 1).padStart(2, "0")}:00` : ""} · ${state.party}명`
  const selecting = state.step === "select"
  const complete = state.step === "complete"
  return (
    <Screen
      header={<TopBar title={selecting ? "장소 상세" : complete ? "체험 완료" : "신청 확인"} onBack={() => selecting ? onClose() : dispatch({ type: "edit" })} backIcon={ChevronLeft} right={<Tag label="예약 UI 체험" tone="gray" />} />}
      footer={
        <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md, gap: space.sm }}>
          {selecting ? <>
            <Txt variant="small" tone="secondary">{state.time ? summary : "날짜와 시간을 선택해주세요"}</Txt>
            <Row gap={space.sm}>
              <Txt variant="bodyStrong" style={{ flex: 1 }}>이용료 연동 예정</Txt>
              <Button label="예약 신청 미리보기" disabled={!state.time} onPress={() => dispatch({ type: "review" })} />
            </Row>
          </> : <Button full label={complete ? "장소로 돌아가기" : "신청 체험하기"} onPress={() => dispatch({ type: complete ? "edit" : "complete" })} />}
        </View>
      }
    >
      {selecting ? <>
        <Txt style={{ fontSize: 40, lineHeight: 48 }}>🏟️</Txt>
        <Txt variant="pageTitle" style={{ marginTop: space.xs }}>{name}</Txt>
        <PropertyList style={{ marginTop: space.md }}>
          <Property icon={MapPin} label="주소">{address || "주소 정보 없음"}</Property>
          <Property label="분류">{category || "운동 시설"}</Property>
          <Property label="출처">{source}</Property>
        </PropertyList>
        {children || contact ? <Toggle title="시설 이용 안내">{children}{contact}</Toggle> : null}
        <Callout>시간·인원은 체험용이며 실제 예약·결제는 진행되지 않아요.</Callout>
        <Section title="예약 시간 선택" caption="예시 시간표 · 다음 날부터 14일 · 1시간 단위" style={{ marginTop: space.xl }}>
          <DateStrip dates={dates} value={state.date} onChange={(date) => dispatch({ type: "date", date })} />
          <Property icon={Users} label="인원">
            <Row gap={space.sm}>
              <Touchable onPress={() => dispatch({ type: "party", party: state.party - 1 })} disabled={state.party === 1} accessibilityRole="button" accessibilityLabel="인원 줄이기" style={partyControl}>
                <Minus size={14} color={color.text} />
              </Touchable>
              <Txt variant="smallStrong">{state.party}명</Txt>
              <Touchable onPress={() => dispatch({ type: "party", party: state.party + 1 })} disabled={state.party === 30} accessibilityRole="button" accessibilityLabel="인원 늘리기" style={partyControl}>
                <Plus size={14} color={color.text} />
              </Touchable>
            </Row>
          </Property>
          <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.md }}>체험 인원 1–30명 · 실제 시설 정원이 아니에요</Txt>
          <Row wrap gap={space.sm}>
            {TIMES.map((time) => <Chip key={time} label={time} selected={state.time === time} onPress={() => dispatch({ type: "time", time })} />)}
          </Row>
        </Section>
        <Section title="후기"><Txt variant="small" tone="tertiary">후기는 아직 연결되지 않았어요.</Txt></Section>
      </> : <>
        <Txt style={{ fontSize: 40, lineHeight: 48 }}>{complete ? "✓" : "📅"}</Txt>
        <Txt variant="pageTitle" style={{ marginTop: space.md }}>{complete ? "예약 신청 체험 완료" : "신청 내용 확인"}</Txt>
        <Txt variant="small" tone="secondary" style={{ marginTop: space.sm }}>{complete ? "실제 예약은 생성되지 않았어요. 시설에도 전달되지 않았습니다." : "선택한 내용이 맞는지 확인해주세요. 실제 신청은 전송하지 않아요."}</Txt>
        <PropertyList style={{ marginTop: space.xl }}>
          <Property label="장소">{name}</Property>
          <Property label="일정">{summary}</Property>
          <Property label="이용료">연동 예정 · 결제 없음</Property>
          <Property label="상태">{complete ? "체험 완료" : "미리보기"}</Property>
        </PropertyList>
        {!complete ? <Button kind="secondary" label="날짜·시간 다시 선택" onPress={() => dispatch({ type: "edit" })} style={{ marginTop: space.lg }} /> : null}
      </>}
    </Screen>
  )
}

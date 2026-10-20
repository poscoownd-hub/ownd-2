// (D5) 새 문의: 시설(필수)·예약(선택) → 제목·내용. 같은 내용 재시도는 같은 멱등키(서버가 기존 문의를 돌려준다).
import { useRef, useState } from "react"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, Callout, ErrorState, LoadingState, PageHeader, Property, PropertyList, Screen, TextField, TopBar, PAGE_PADDING, space, useToast } from "@ownd/ui"
import { View } from "react-native"
import { param } from "../../components/nav"
import { api, errorMessage, isUnreachable, newKey } from "../../lib/api"
import { dateLabel, timeHM } from "../../lib/format"
import { useApi } from "../../lib/useApi"

export default function NewInquiry() {
  const p = useLocalSearchParams<{ facilityId: string; bookingId?: string }>()
  const facilityId = param(p.facilityId) ?? ""
  const bookingId = param(p.bookingId)
  const toast = useToast()
  const facility = useApi(() => api.getFacility(facilityId), ["facility", facilityId])
  const booking = useApi(bookingId ? () => api.getBooking(bookingId) : null, ["booking", bookingId])
  const [subject, setSubject] = useState("")
  const [body, setBody] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const key = useRef<{ k: string; sig: string } | null>(null)
  const ok = subject.trim().length > 0 && body.trim().length > 0

  const submit = async () => {
    const sig = `${subject.trim()}\n${body.trim()}`
    if (!key.current || key.current.sig !== sig) key.current = { k: newKey(), sig }
    setBusy(true)
    setError(null)
    try {
      const res = await api.createInquiry({ facilityId, bookingId: bookingId ?? null, subject: subject.trim(), body: body.trim(), idempotencyKey: key.current.k })
      toast("문의를 보냈어요")
      router.replace({ pathname: "/inquiry/[id]", params: { id: res.inquiry.inquiryId } })
    } catch (e) {
      setError(errorMessage(e))
      if (!isUnreachable(e)) key.current = null
    } finally {
      setBusy(false)
    }
  }

  const header = <TopBar onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))} backIcon={ChevronLeft} title="시설에 문의" />
  const footer = (
    <View style={{ paddingHorizontal: PAGE_PADDING, paddingTop: space.md }}>
      <Button full label="문의 보내기" busy={busy} disabled={!ok || !facility.data} onPress={() => void submit()} />
    </View>
  )
  if (!facility.data)
    return <Screen header={header}>{facility.error ? <ErrorState offline={isUnreachable(facility.error)} message={errorMessage(facility.error)} onRetry={facility.reload} /> : <LoadingState />}</Screen>
  const tz = facility.data.facility.timezone
  return (
    <Screen header={header} footer={footer}>
      <PageHeader emoji="💬" title={facility.data.facility.name} description="사장님에게 직접 보내는 문의예요" />
      {booking.data ? (
        <PropertyList style={{ marginBottom: space.lg }}>
          <Property label="관련 예약">{`${dateLabel(booking.data.booking.slotStartsAt, tz)} ${timeHM(booking.data.booking.slotStartsAt, tz)} · ${booking.data.space.name}`}</Property>
        </PropertyList>
      ) : null}
      <TextField label="제목" value={subject} onChangeText={setSubject} maxLength={60} placeholder="예: 주차 가능 여부" editable={!busy} />
      <TextField label="내용" hint="1000자 이하" value={body} onChangeText={setBody} maxLength={1000} multiline placeholder="궁금한 점을 적어주세요. 연락처 등 개인정보는 꼭 필요할 때만 적어주세요." editable={!busy} />
      {error ? (
        <Callout emoji="⚠️" tone="red">
          {error}
        </Callout>
      ) : null}
    </Screen>
  )
}

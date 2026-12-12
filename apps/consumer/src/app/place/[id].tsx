// 외부 공공·민간 시설 상세(v3). 오운디 예약 재고가 아니다.
// 출처·데이터 성격·신선도·예약 경로(연결 수준별 버튼)·자격 조건·주변 공유 주차장·관련 운동 강좌.
// 외부 이동 전 확인 시트로 "이동 ≠ 예약 완료"를 알린다. 오운디 방문 인증 후기는 붙이지 않는다.
import { useState } from "react"
import { Linking } from "react-native"
import { router, useLocalSearchParams } from "expo-router"
import { ChevronLeft } from "lucide-react-native"
import { Button, Callout, ErrorState, LoadingState, Row, Screen, Sheet, Tag, TopBar, Txt, space, useToast } from "@ownd/ui"
import { ExternalPlaceBody } from "../../components/ExternalPlaceBody"
import { PlaceBookingPreview } from "../../components/PlaceBookingPreview"
import { sportLabel } from "@ownd/core/contract"
import { externalSourceSector } from "../../components/home/homeJev"
import { param } from "../../components/nav"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useApi } from "../../lib/useApi"

export default function PlaceDetail() {
  const id = param(useLocalSearchParams().id)
  const res = useApi(id ? () => api.externalPlace(id) : null, ["external-place", id])
  const [confirm, setConfirm] = useState<string | null>(null)
  const toast = useToast()
  const back = () => (router.canGoBack() ? router.back() : router.replace("/places"))
  const d = res.data

  const openExternal = async (url: string) => {
    setConfirm(null)
    try {
      await Linking.openURL(url)
    } catch {
      toast("기관 사이트를 열지 못했어요.")
    }
  }

  const listing = d?.listing
  const preview = listing?.kind === "FACILITY" && externalSourceSector(listing.source) === "민간"
  const body = d ? <ExternalPlaceBody d={d} integrated={preview} onOpen={(url) => setConfirm(url)} onCall={(tel) => void openExternal(`tel:${tel.replace(/[^0-9+]/g, "")}`)} onOpenPlace={(listingId) => router.push({ pathname: "/place/[id]", params: { id: listingId } })} /> : null
  return (
    <>
      {d && preview ? (
        <PlaceBookingPreview key={listing.listingId} name={listing.name} category={listing.sportCodes.map(sportLabel).join(" · ")} address={listing.address ?? ""} source={d.sourceLabel} onClose={back}>{body}</PlaceBookingPreview>
      ) : (
        <Screen header={<TopBar title={listing?.name ?? "시설"} onBack={back} backIcon={ChevronLeft} />} refreshing={res.refreshing} onRefresh={res.refresh}>
          {res.loading ? <LoadingState /> : null}
          {res.error ? <ErrorState offline={isUnreachable(res.error)} message={errorMessage(res.error)} onRetry={res.reload} /> : null}
          {body}
        </Screen>
      )}
      <Sheet
        visible={!!confirm}
        onClose={() => setConfirm(null)}
        title="기관 사이트로 이동할까요?"
        footer={confirm ? <Button full label="기관 사이트 열기" onPress={() => void openExternal(confirm)} /> : null}
      >
        <Callout emoji="ℹ️" tone="yellow" title="예약이 완료된 것은 아니에요">
          {d?.channel?.disclaimer ?? "기관 사이트로 이동해도 예약이 완료된 것은 아니에요."}
        </Callout>
        {d?.channel?.badges.length ? (
          <Row wrap gap={space.xs} style={{ marginTop: space.md }}>
            {d.channel.badges.map((b) => (
              <Tag key={b} label={b} tone="gray" />
            ))}
          </Row>
        ) : null}
        <Txt variant="caption" tone="tertiary" style={{ marginTop: space.md }}>
          오운디는 기관 사이트의 예약 결과를 받지 않아요. 예약 내역은 기관 화면·문자로 확인하세요.
        </Txt>
      </Sheet>
    </>
  )
}

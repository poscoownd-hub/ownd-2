// 공공시설은 기존 이용 안내·기관 사이트 연결을 유지하고, 민간 체육시설업만 예약 UI 체험을 제공한다.
// 주차장·강좌 역시 기존 안내 시트를 유지한다.
import { useState } from "react"
import { Linking, Modal } from "react-native"
import { PlaceBookingPreview } from "../PlaceBookingPreview"
import { sportLabel } from "@ownd/core/contract"
import { externalSourceSector } from "./homeJev"
import { router } from "expo-router"
import { Button, Callout, ErrorState, KakaoMap, LoadingState, Row, Sheet, Tag, Txt, space, useToast } from "@ownd/ui"
import { ExternalPlaceBody } from "../ExternalPlaceBody"
import { api, errorMessage, isUnreachable } from "../../lib/api"
import { useApi } from "../../lib/useApi"

type MapConfig = { apiKey: string; origin: string } | null

export function PublicPlaceSheet({ listingId, onClose, mapConfig }: { listingId: string | null; onClose: () => void; mapConfig: MapConfig }) {
  const result = useApi(listingId ? () => api.externalPlace(listingId) : null, ["home-public-place", listingId])
  const [confirmUrl, setConfirmUrl] = useState<string | null>(null)
  const toast = useToast()
  const detail = result.data
  const listing = detail?.listing
  const preview = !!listingId && listing?.kind === "FACILITY" && externalSourceSector(listing.source) === "민간"
  const call = async (tel: string) => {
    const phone = tel.replace(/[^0-9+]/g, "")
    if (!phone) return
    try {
      await Linking.openURL(`tel:${phone}`)
    } catch {
      toast("전화 앱을 열지 못했어요. 표시된 전화번호로 문의해주세요.")
    }
  }
  const openExternal = async () => {
    if (!confirmUrl) return
    const url = confirmUrl
    setConfirmUrl(null)
    try {
      await Linking.openURL(url)
    } catch {
      toast("기관 사이트를 열지 못했어요.")
    }
  }
  // 주변 주차장·관련 강좌는 시트를 닫고 전체 상세 화면으로 연다
  const openPlace = (id: string) => {
    onClose()
    router.push({ pathname: "/place/[id]", params: { id } })
  }

  const body = detail ? <ExternalPlaceBody
    d={detail} integrated={preview} onOpen={setConfirmUrl} onCall={(tel) => void call(tel)} onOpenPlace={openPlace}
    map={mapConfig && detail.listing.location ? <KakaoMap apiKey={mapConfig.apiKey} origin={mapConfig.origin} center={detail.listing.location} markers={[{ id: detail.listing.listingId, lat: detail.listing.location.lat, lng: detail.listing.location.lng, title: detail.listing.name }]} autoFit={false} height={170} /> : null}
  /> : null
  return (
    <>
      <Modal visible={preview} animationType="slide" onRequestClose={onClose}>
        {preview && listing ? <PlaceBookingPreview key={listing.listingId} name={listing.name} category={listing.sportCodes.map(sportLabel).join(" · ")} address={listing.address ?? ""} source={detail?.sourceLabel ?? "공공시설 정보"} onClose={onClose}>{body}</PlaceBookingPreview> : null}
      </Modal>
      <Sheet visible={!!listingId && !preview} onClose={onClose} title={listing?.name ?? "공공시설 상세"} footer={<Button kind="secondary" full label="닫기" onPress={onClose} />}>
        {result.loading ? <LoadingState label="공공시설 정보를 불러오는 중" /> : null}
        {result.error ? <ErrorState offline={isUnreachable(result.error)} message={errorMessage(result.error)} onRetry={result.reload} /> : null}
        {body}
      </Sheet>
      <Sheet visible={!!confirmUrl} onClose={() => setConfirmUrl(null)} title="기관 사이트로 이동할까요?" footer={confirmUrl ? <Button full label="기관 사이트 열기" onPress={() => void openExternal()} /> : null}>
        <Callout tone="yellow" title="예약이 완료된 것은 아니에요">
          {detail?.channel?.disclaimer ?? "기관 사이트로 이동해도 예약이 완료된 것은 아니에요."}
        </Callout>
        {detail?.channel?.badges.length ? (
          <Row wrap gap={space.xs} style={{ marginTop: space.md }}>
            {detail.channel.badges.map((badge) => <Tag key={badge} label={badge} tone="gray" />)}
          </Row>
        ) : null}
        <Txt variant="caption" tone="tertiary" style={{ marginTop: space.md }}>오운디는 기관 사이트의 예약 결과를 받지 않아요. 예약 내역은 기관 화면·문자로 확인하세요.</Txt>
      </Sheet>
    </>
  )
}

// 카카오 공식 장소 검색 결과를 앱 내부에서 표시한다. 외부 상세 페이지로 보내지 않는다.
import { useState } from "react"
import { Linking, Modal, View } from "react-native"
import { PlaceBookingPreview } from "./PlaceBookingPreview"
import { Phone } from "lucide-react-native"
import { kakaoPlaceSector } from "./home/homeJev"
import { Button, KakaoMap, type KakaoPlaceResult, Property, PropertyList, Row, Sheet, Tag, Txt, space, useToast } from "@ownd/ui"

type MapConfig = { apiKey: string; origin: string }

export function KakaoPlaceSheet({ place, onClose, mapConfig }: {
  place: KakaoPlaceResult | null
  onClose: () => void
  mapConfig: MapConfig | null
}) {
  const toast = useToast()
  const preview = !!place && kakaoPlaceSector(place) === "민간"
  const openPlaceInfo = async () => {
    if (!place?.url) return
    try { await Linking.openURL(place.url) } catch { toast("장소 정보 페이지를 열지 못했어요.") }
  }
  const phone = place?.phone?.replace(/[^0-9+]/g, "")
  const call = async () => {
    if (!phone) return
    try {
      await Linking.openURL(`tel:${phone}`)
    } catch {
      toast("전화 앱을 열지 못했어요. 표시된 전화번호로 문의해주세요.")
    }
  }
  return (
    <>
      <Modal visible={preview} animationType="slide" onRequestClose={onClose}>
        {preview && place ? <PlaceBookingPreview key={place.id} name={place.name} category={place.category} address={place.roadAddress || place.lotAddress || place.address} source="카카오 장소 정보" onClose={onClose}
          contact={phone ? <Button kind="secondary" icon={Phone} label="시설에 전화 문의" onPress={() => void call()} style={{ marginBottom: space.lg }} /> : null}>
          <PlaceDetails key={place.id} place={place} mapConfig={mapConfig} />
        </PlaceBookingPreview> : null}
      </Modal>
      <Sheet visible={!!place && !preview} onClose={onClose} title={place?.name ?? "공공시설 정보"} footer={<Row gap={space.sm}>
        <Button kind="secondary" label="닫기" onPress={onClose} />
        {phone ? <Button kind="secondary" label="전화 문의" onPress={() => void call()} /> : null}
        {place?.url ? <Button label="카카오 장소 정보 보기" onPress={() => void openPlaceInfo()} style={{ flex: 1 }} /> : null}
      </Row>}>
        {place && !preview ? <PlaceDetails key={place.id} place={place} mapConfig={mapConfig} integrated={false} /> : null}
        <Txt variant="small" tone="secondary" style={{ marginTop: space.md }}>공공시설 예약은 해당 기관 사이트에서 진행해주세요. 이 카카오 장소 정보에는 공식 예약 주소가 제공되지 않아요.</Txt>
      </Sheet>
    </>
  )
}

function PlaceDetails({ place, mapConfig, integrated = true }: { place: KakaoPlaceResult; mapConfig: MapConfig | null; integrated?: boolean }) {
  const [mapFailed, setMapFailed] = useState(false)
  return (
    <View style={{ gap: space.md }}>
      <Row wrap gap={space.xs}>
        <Tag label={kakaoPlaceSector(place)} tone="default" />
        {!integrated ? <Tag label="카카오 장소 정보" tone="gray" /> : null}
        {place.distanceKm !== null ? <Tag label={`검색 중심에서 ${place.distanceKm.toFixed(1)}km`} tone="gray" /> : null}
      </Row>
      {mapConfig && !mapFailed ? <KakaoMap apiKey={mapConfig.apiKey} origin={mapConfig.origin} center={place} markers={[{ id: place.id, lat: place.lat, lng: place.lng, title: place.name }]} autoFit={false} height={190} onError={() => setMapFailed(true)} /> : null}
      <PropertyList>
        {!integrated ? <>
          <Property label="분류">{place.category || "분류 정보 없음"}</Property>
          {place.roadAddress ? <Property label="도로명 주소">{place.roadAddress}</Property> : null}
          {!place.roadAddress && !place.lotAddress ? <Property label="주소">{place.address || "주소 정보 없음"}</Property> : null}
        </> : null}
        {place.lotAddress && (!integrated || place.roadAddress && place.roadAddress !== place.lotAddress) ? <Property label="지번 주소">{place.lotAddress}</Property> : null}
        <Property label="전화번호">{place.phone || "전화번호 정보 없음"}</Property>
      </PropertyList>
    </View>
  )
}

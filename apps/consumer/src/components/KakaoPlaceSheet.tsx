// 카카오 공식 장소 검색 결과를 앱 내부에서 표시한다. 외부 상세 페이지로 보내지 않는다.
import { useState } from "react"
import { Linking, View } from "react-native"
import { MapPin, Phone } from "lucide-react-native"
import { kakaoPlaceSector } from "./home/homeJev"
import { Button, KakaoMap, type KakaoPlaceResult, Property, PropertyList, Row, Sheet, Tag, Txt, space, useToast } from "@ownd/ui"

type MapConfig = { apiKey: string; origin: string }

export function KakaoPlaceSheet({ place, onClose, mapConfig }: {
  place: KakaoPlaceResult | null
  onClose: () => void
  mapConfig: MapConfig | null
}) {
  const toast = useToast()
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
    <Sheet visible={!!place} onClose={onClose} title={place?.name ?? "장소 상세"} footer={place ? (
      <Row gap={space.sm}>
        <Button kind="secondary" label="닫기" style={{ flex: 1 }} onPress={onClose} />
        {phone ? <Button icon={Phone} label="전화 문의" style={{ flex: 1 }} onPress={() => void call()} /> : null}
      </Row>
    ) : null}>
      {place ? <PlaceDetails key={place.id} place={place} mapConfig={mapConfig} /> : null}
    </Sheet>
  )
}

function PlaceDetails({ place, mapConfig }: { place: KakaoPlaceResult; mapConfig: MapConfig | null }) {
  const [mapFailed, setMapFailed] = useState(false)
  return (
    <View style={{ gap: space.md }}>
      <Row wrap gap={space.xs}>
        <Tag label={kakaoPlaceSector(place)} tone="default" />
        <Tag label="카카오 장소 정보" tone="gray" />
        {place.category ? <Tag label={place.category.split(" > ").at(-1)!} tone="default" /> : null}
        {place.distanceKm !== null ? <Tag label={`검색 중심에서 ${place.distanceKm.toFixed(1)}km`} tone="gray" /> : null}
      </Row>
      {mapConfig && !mapFailed ? <KakaoMap apiKey={mapConfig.apiKey} origin={mapConfig.origin} center={place} markers={[{ id: place.id, lat: place.lat, lng: place.lng, title: place.name }]} autoFit={false} height={190} onError={() => setMapFailed(true)} /> : null}
      <PropertyList>
        <Property label="이름">{place.name}</Property>
        <Property label="분류">{place.category || "분류 정보 없음"}</Property>
        {place.roadAddress ? <Property icon={MapPin} label="도로명 주소">{place.roadAddress}</Property> : null}
        {place.lotAddress ? <Property icon={MapPin} label="지번 주소">{place.lotAddress}</Property> : null}
        {!place.roadAddress && !place.lotAddress ? <Property icon={MapPin} label="주소">{place.address || "주소 정보 없음"}</Property> : null}
        <Property icon={Phone} label="전화번호">{place.phone || "전화번호 정보 없음"}</Property>
      </PropertyList>
      <Txt variant="caption" tone="tertiary">운영시간·이용료·사진·후기는 카카오 장소 검색 API에서 제공되지 않아요. 이용 조건과 예약 가능 여부는 시설에 확인해주세요.</Txt>
    </View>
  )
}

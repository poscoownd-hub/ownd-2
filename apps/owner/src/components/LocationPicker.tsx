// 시설 위치 고르기: 주소 검색 → 후보 선택 → 지도에서 핀 확인·미세 조정 → (부모가) 저장.
// 주소 검색 순서
//  1) 카카오 지도 열림(Android·iOS WebView, 웹 미리보기 모두): 카카오 지도 JS SDK services.Geocoder(기기·브라우저에서 호출, 공개 JavaScript 키). AWS 앱 API는 인터넷이 없어 서버를 거치지 않는다.
//  2) 지도 안 열림: 서버 GET /api/owner/geo/address(로컬 .env의 REST 키 / 운영은 주소 검색 Lambda). 실패하면 이유를 보여 준다.
//  3) 둘 다 안 되면 위도·경도 직접 입력(기존 방식).
// 좌표는 사람이 고른 값만 저장한다(추측해 채우지 않음). 지역(행정구역 코드)은 부모가 따로 고른다.
import { useRef, useState } from "react"
import { View } from "react-native"
import { Search } from "lucide-react-native"
import type { AddressResult, KakaoMapHandle } from "@ownd/ui"
import { Button, Callout, Divider, KakaoMap, ListRow, TextField, Txt, space } from "@ownd/ui"
import { api, errorMessage } from "../lib/api"
import { useKakaoMapConfig } from "../lib/maps"

interface PickedLocation {
  lat: number
  lng: number
}

export function LocationPicker({ address, value, onChange }: { address: string; value: PickedLocation | null; onChange: (p: PickedLocation) => void }) {
  const cfg = useKakaoMapConfig()
  const map = useRef<KakaoMapHandle>(null)
  const [mapError, setMapError] = useState<string | null>(null)
  const [mapReady, setMapReady] = useState(false)
  const [query, setQuery] = useState(address)
  const [items, setItems] = useState<AddressResult[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nativeMap = cfg.state === "ready" && !!cfg.apiKey && !mapError

  const search = async () => {
    const q = query.trim()
    if (q.length < 2) return
    setBusy(true)
    setError(null)
    setItems(null)
    try {
      if (nativeMap && mapReady && map.current) setItems(await map.current.searchAddress(q))
      else {
        const r = await api.owner.lookupAddress(q)
        setItems(r.items.map((x) => ({ address: x.address, roadAddress: x.roadAddress, lat: x.location.lat, lng: x.location.lng })))
      }
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const choose = (r: AddressResult) => {
    onChange({ lat: r.lat, lng: r.lng })
    map.current?.moveTo({ lat: r.lat, lng: r.lng }, 3)
    setItems(null)
  }

  return (
    <View>
      <TextField label="주소로 위치 찾기" value={query} onChangeText={setQuery} placeholder="예: 서울 성동구 왕십리로 1" returnKeyType="search" onSubmitEditing={() => void search()} />
      <Button kind="secondary" size="sm" icon={Search} label="주소 검색" busy={busy} disabled={query.trim().length < 2 || (nativeMap && !mapReady)} onPress={() => void search()} style={{ alignSelf: "flex-start", marginBottom: space.sm }} />
      {error ? (
        <Callout emoji="⚠️" tone="yellow">
          {`${error}\n지도를 눌러 위치를 찍거나 아래 위도·경도를 직접 입력해주세요.`}
        </Callout>
      ) : null}
      {items ? (
        items.length === 0 ? (
          <Txt variant="small" tone="tertiary" style={{ marginBottom: space.sm }}>
            맞는 주소가 없어요. 도로명·번지까지 적어보세요.
          </Txt>
        ) : (
          <View style={{ marginBottom: space.sm }}>
            {items.map((r, i) => (
              <View key={`${r.lat},${r.lng},${i}`}>
                {i > 0 ? <Divider /> : null}
                <ListRow emoji="📍" title={r.roadAddress ?? r.address} subtitle={r.roadAddress ? r.address : undefined} chevron onPress={() => choose(r)} />
              </View>
            ))}
          </View>
        )
      ) : null}
      {nativeMap ? (
        <View style={{ marginBottom: space.sm }}>
          <KakaoMap
            ref={map}
            apiKey={cfg.apiKey!}
            origin={cfg.origin}
            center={value ?? { lat: 37.5665, lng: 126.978 }}
            level={value ? 3 : 7}
            pickable
            picked={value}
            height={220}
            onReady={() => setMapReady(true)}
            onError={setMapError}
            onPick={(p) => onChange(p)}
          />
          <Txt variant="caption" tone="tertiary" style={{ marginTop: space.xs }}>
            지도를 누르면 그 자리로 핀이 옮겨져요. 입구 위치에 맞춰주세요.
          </Txt>
        </View>
      ) : (
        <Txt variant="caption" tone="tertiary" style={{ marginBottom: space.sm }}>
          {`지도 미리보기를 열 수 없어요${mapError ? ` (${mapError})` : cfg.reason ? ` (${cfg.reason})` : ""}. 주소 검색 결과나 직접 입력한 좌표로 저장해요.`}
        </Txt>
      )}
    </View>
  )
}

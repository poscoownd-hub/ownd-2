// 통합 검색 지도.
// - 카카오 JavaScript 키가 있으면: 카카오 지도(@ownd/ui KakaoMap — Android·iOS는 WebView, 웹 미리보기는 페이지에서 직접. 같은 공개 JavaScript 키, 원점은 콘솔 JavaScript SDK 도메인)
// - 그 외(키 없음·지도가 열리지 않음): 좌표 투영 간이 지도 — 실제 지도가 아님을 표시한다
// - 좌표 없는 항목은 지도에 올리지 않고 개수만 알린다(좌표를 추측하지 않음)
import { useEffect, useMemo, useRef, useState } from "react"
import { Pressable, View, type LayoutChangeEvent } from "react-native"
import type { GeoPoint, PlaceSummary } from "@ownd/core/contract"
import { KakaoMap, type KakaoMapHandle, Txt, color, radius, space } from "@ownd/ui"
import { useKakaoMapConfig } from "../lib/maps"

type Located = PlaceSummary & { location: GeoPoint }

function SimpleMap({ items, center, me, onOpen, height }: { items: Located[]; center: GeoPoint; me: GeoPoint | null; onOpen: (p: PlaceSummary) => void; height: number }) {
  const [w, setW] = useState(335)
  const span = useMemo(() => {
    if (!items.length) return 0.04
    const d = Math.max(...items.map((i) => Math.max(Math.abs(i.location.lat - center.lat), Math.abs(i.location.lng - center.lng))))
    return Math.max(d * 2.4, 0.02)
  }, [items, center])
  const project = (p: GeoPoint) => ({ x: w / 2 + ((p.lng - center.lng) / (span * 1.25)) * w, y: height / 2 - ((p.lat - center.lat) / span) * height })
  const myPoint = me ? project(me) : null
  return (
    <View onLayout={(e: LayoutChangeEvent) => setW(e.nativeEvent.layout.width)} style={{ height, borderRadius: radius.card, overflow: "hidden", borderWidth: 1, borderColor: color.border, backgroundColor: color.bgSubtle }}>
      {items.map((it) => {
        const { x, y } = project(it.location)
        if (x < 0 || x > w || y < 0 || y > height) return null
        const own = it.kind === "OWND_FACILITY"
        return (
          <Pressable key={it.id} onPress={() => onOpen(it)} accessibilityLabel={`${it.name} 지도 핀`} hitSlop={10} style={{ position: "absolute", left: x - 7, top: y - 7, width: 14, height: 14, borderRadius: 7, backgroundColor: own ? color.accent : color.bg, borderWidth: 2, borderColor: own ? color.bg : color.textSecondary }} />
        )
      })}
      {myPoint ? <View pointerEvents="none" accessibilityLabel="내 위치" style={{ position: "absolute", left: myPoint.x - 9, top: myPoint.y - 9, width: 18, height: 18, borderRadius: 9, backgroundColor: "#2563EB", borderWidth: 3, borderColor: color.bg }} /> : null}
      <View style={{ position: "absolute", left: space.sm, bottom: space.sm, backgroundColor: color.bg, borderRadius: radius.control, paddingHorizontal: space.sm, paddingVertical: space.xs, borderWidth: 1, borderColor: color.border }}>
        <Txt variant="caption" tone="secondary">
          🔵 내 위치 · ● 오운디 예약 · ○ 외부 기관
        </Txt>
      </View>
    </View>
  )
}

export function PlacesMap({ places, fallbackCenter, userLocation = null, onOpen, height = 360 }: { places: PlaceSummary[]; fallbackCenter: GeoPoint; userLocation?: GeoPoint | null; onOpen: (p: PlaceSummary) => void; height?: number }) {
  const cfg = useKakaoMapConfig()
  const [mapError, setMapError] = useState<string | null>(null)
  const located = places.filter((p): p is Located => !!p.location)
  const missing = places.length - located.length
  const markerKey = located.map((p) => `${p.id}:${p.location.lat}:${p.location.lng}`).join("|")
  const mapRef = useRef<KakaoMapHandle>(null)
  const [mapReady, setMapReady] = useState(false)
  const center = userLocation ?? (located.length ? { lat: located.reduce((s, p) => s + p.location.lat, 0) / located.length, lng: located.reduce((s, p) => s + p.location.lng, 0) / located.length } : fallbackCenter)
  const userLat = userLocation?.lat
  const userLng = userLocation?.lng
  useEffect(() => {
    if (mapReady && userLat !== undefined && userLng !== undefined) mapRef.current?.moveTo({ lat: userLat, lng: userLng }, 5)
  }, [mapReady, markerKey, userLat, userLng])
  const real = cfg.state === "ready" && !!cfg.apiKey && !mapError
  return (
    <View style={{ gap: space.sm }}>
      {real ? (
        <KakaoMap
          ref={mapRef}
          apiKey={cfg.apiKey!}
          origin={cfg.origin}
          center={center}
          markers={located.map((p) => ({ id: p.id, lat: p.location.lat, lng: p.location.lng, title: p.name, tone: p.kind === "OWND_FACILITY" ? ("accent" as const) : ("muted" as const) }))}
          me={userLocation}
          height={height}
          onReady={() => setMapReady(true)}
          onError={setMapError}
          onMarkerPress={(id) => {
            const p = located.find((x) => x.id === id)
            if (p) onOpen(p)
          }}
        />
      ) : (
        <SimpleMap items={located} center={center} me={userLocation} onOpen={onOpen} height={height} />
      )}
      {cfg.state === "unavailable" || mapError ? (
        <Txt variant="caption" tone="tertiary">{`간이 지도(실제 지도 아님) · ${mapError ?? cfg.reason ?? "카카오 지도를 열 수 없어요"}`}</Txt>
      ) : null}
      {missing > 0 ? (
        <Txt variant="caption" tone="tertiary">
          좌표가 없는 {missing}곳은 지도에 표시하지 않았어요(목록에서 볼 수 있어요).
        </Txt>
      ) : null}
    </View>
  )
}

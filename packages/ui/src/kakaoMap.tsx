// 카카오 지도(웹 — Expo 웹 미리보기). 네이티브 구현은 kakaoMap.native.tsx(Metro 플랫폼 확장자로 선택).
// 같은 KakaoMapProps/KakaoMapHandle로 카카오 지도 JavaScript SDK(공식 Web API)를 페이지에 직접 띄운다 — 화면 코드는 플랫폼을 몰라도 된다.
// 공식: https://apis.map.kakao.com/web/guide/ (autoload=false + kakao.maps.load, libraries=services 로 주소 검색)
// - 웹에서는 문서 원점 = 지금 페이지 주소(예: http://localhost:8081). 그 주소가 카카오 콘솔 JavaScript SDK 도메인에 등록돼 있어야 열린다. props.origin은 쓰지 않는다.
// - 지도가 열리지 않으면(키·도메인·네트워크) onError로 알린다. 부모가 간이 지도로 바꾸고 이유를 보여 준다.
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react"
import { View } from "react-native"
import type { AddressResult, KakaoMapHandle, KakaoMapProps } from "./kakaoMapTypes"
import { color, radius } from "./tokens"
import { searchNearbyPlaces, searchKeywordPlaces as searchKakaoKeywordPlaces, type PlaceDocument } from "./kakaoPlaces"

/** WebView(네이티브) 구현 여부 — 웹은 WebView 없이 페이지에서 직접 연다 */
export const KAKAO_NATIVE_MAP_SUPPORTED = false
/** 이 플랫폼에서 KakaoMap이 실제 지도를 그리는지(웹·네이티브 모두 true) */
export const KAKAO_MAP_SUPPORTED = true

/* eslint-disable @typescript-eslint/no-explicit-any -- 카카오 SDK는 타입 정의가 없다 */
type Kakao = any
let loader: { key: string; promise: Promise<Kakao> } | null = null

/** SDK를 한 번만 넣는다(services 포함). 실패하면 다음 호출에서 다시 시도 */
function loadKakaoMapsSdk(apiKey: string): Promise<Kakao> {
  const w = globalThis as unknown as { kakao?: { maps?: { load?: (cb: () => void) => void; services?: unknown } }; document?: Document }
  if (!w.document) return Promise.reject(new Error("지도는 브라우저에서만 열 수 있어요"))
  if (loader && loader.key === apiKey) return loader.promise
  const promise = new Promise<Kakao>((resolve, reject) => {
    const ready = () => w.kakao!.maps!.load!(() => resolve(w.kakao!.maps))
    if (w.kakao?.maps?.load && w.kakao.maps.services) return ready()
    const s = w.document!.createElement("script")
    s.src = `https://dapi.kakao.com/v2/maps/sdk.js?autoload=false&libraries=services&appkey=${encodeURIComponent(apiKey)}`
    s.async = true
    s.onload = () => (w.kakao?.maps?.load ? ready() : reject(new Error("카카오 지도 SDK가 열리지 않았어요(키 또는 JavaScript SDK 도메인 등록 확인)")))
    s.onerror = () => reject(new Error("카카오 지도 스크립트를 불러오지 못했어요(네트워크 또는 도메인 미등록)"))
    w.document!.head.appendChild(s)
  })
  loader = { key: apiKey, promise }
  promise.catch(() => {
    if (loader?.promise === promise) loader = null
  })
  return promise
}

function dot(fill: string, stroke: string, size: number): HTMLDivElement {
  const d = document.createElement("div")
  d.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;background:${fill};border:2px solid ${stroke};box-shadow:0 1px 3px rgba(0,0,0,.3);cursor:pointer`
  return d
}

export const KakaoMap = forwardRef<KakaoMapHandle, KakaoMapProps>(function KakaoMap(props, ref) {
  const { apiKey, center, level = 5, markers = [], autoFit = true, picked = null, me = null, height } = props
  const el = useRef<View>(null)
  const k = useRef<Kakao>(null)
  const map = useRef<Kakao>(null)
  const overlays = useRef<Kakao[]>([])
  const pickPin = useRef<Kakao>(null)
  const mePin = useRef<Kakao>(null)
  const cb = useRef(props)
  cb.current = props
  const [ready, setReady] = useState(false)

  // 처음 한 번만 center·level로 만든다(이후 이동은 moveTo·마커 맞춤으로)
  useEffect(() => {
    let cancelled = false
    loadKakaoMapsSdk(apiKey)
      .then((maps) => {
        const node = el.current as unknown as HTMLElement | null
        if (cancelled || !node) return
        k.current = maps
        const m = new maps.Map(node, { center: new maps.LatLng(center.lat, center.lng), level })
        map.current = m
        const idle = () => {
          const c = m.getCenter()
          const ne = m.getBounds().getNorthEast()
          const R = 6371
          const dLat = ((ne.getLat() - c.getLat()) * Math.PI) / 180
          const dLng = ((ne.getLng() - c.getLng()) * Math.PI) / 180
          const h = Math.sin(dLat / 2) ** 2 + Math.cos((c.getLat() * Math.PI) / 180) * Math.cos((ne.getLat() * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
          cb.current.onIdle?.({ center: { lat: c.getLat(), lng: c.getLng() }, radiusKm: 2 * R * Math.asin(Math.sqrt(h)), level: m.getLevel() })
        }
        maps.event.addListener(m, "idle", idle)
        maps.event.addListener(m, "click", (e: Kakao) => {
          if (!cb.current.pickable) return
          cb.current.onPick?.({ lat: e.latLng.getLat(), lng: e.latLng.getLng() })
        })
        setReady(true)
        cb.current.onReady?.()
        idle()
      })
      .catch((e: Error) => !cancelled && cb.current.onError?.(e.message))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey])

  // 컨테이너 크기가 바뀌면 지도 다시 맞춤(웹은 레이아웃이 늦게 정해질 수 있다)
  useEffect(() => {
    if (ready) map.current?.relayout()
  }, [ready, height])

  const markerKey = markers.map((m) => `${m.id}:${m.lat}:${m.lng}:${m.tone ?? ""}`).join("|")
  useEffect(() => {
    const maps = k.current
    const m = map.current
    if (!ready || !maps || !m) return
    for (const o of overlays.current) o.setMap(null)
    overlays.current = markers.map((it) => {
      const muted = it.tone === "muted"
      const d = dot(muted ? color.bg : color.accent, muted ? color.textSecondary : color.bg, 16)
      d.setAttribute("role", "button")
      d.setAttribute("aria-label", it.title)
      d.title = it.title
      d.onclick = (ev) => {
        ev.stopPropagation()
        cb.current.onMarkerPress?.(it.id)
      }
      const o = new maps.CustomOverlay({ position: new maps.LatLng(it.lat, it.lng), content: d, xAnchor: 0.5, yAnchor: 0.5, clickable: true })
      o.setMap(m)
      return o
    })
    if (autoFit && markers.length >= 2) {
      const b = new maps.LatLngBounds()
      for (const it of markers) b.extend(new maps.LatLng(it.lat, it.lng))
      m.setBounds(b)
    } else if (autoFit && markers.length === 1) m.setCenter(new maps.LatLng(markers[0]!.lat, markers[0]!.lng))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, markerKey, autoFit])

  useEffect(() => {
    if (ready && !autoFit && k.current) map.current?.setCenter(new k.current.LatLng(center.lat, center.lng))
  }, [ready, autoFit, center.lat, center.lng])

  useEffect(() => {
    const maps = k.current
    if (!ready || !maps) return
    pickPin.current?.setMap(null)
    pickPin.current = picked ? new maps.Marker({ map: map.current, position: new maps.LatLng(picked.lat, picked.lng) }) : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, picked?.lat, picked?.lng])

  useEffect(() => {
    const maps = k.current
    if (!ready || !maps) return
    mePin.current?.setMap(null)
    mePin.current = me ? new maps.CustomOverlay({ map: map.current, position: new maps.LatLng(me.lat, me.lng), content: dot("#2383E2", "#FFFFFF", 12), xAnchor: 0.5, yAnchor: 0.5 }) : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, me?.lat, me?.lng])

  useImperativeHandle(ref, () => ({
    searchPlaces(query, searchCenter, radiusKm) {
      const maps = k.current
      if (!ready || !maps?.services) return Promise.reject(new Error("지도를 아직 불러오는 중이에요."))
      return searchNearbyPlaces((q, options) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("장소 검색 응답이 없어요. 다시 시도해주세요.")), 10000)
        new maps.services.Places().keywordSearch(q, (items: never[], status: string) => {
          clearTimeout(timer)
          if (status === maps.services.Status.OK) resolve(items)
          else if (status === maps.services.Status.ZERO_RESULT) resolve([])
          else reject(new Error("주변 장소 조회에 실패했어요. 다시 시도해주세요."))
        }, options)
      }), query, searchCenter, radiusKm)
    },
    searchKeywordPlaces(query, categoryGroupCode) {
      const maps = k.current
      if (!ready || !maps?.services) return Promise.reject(new Error("지도를 아직 불러오는 중이에요."))
      return searchKakaoKeywordPlaces((q, options) => new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("학교 검색 응답이 없어요. 다시 시도해주세요.")), 10000)
        new maps.services.Places().keywordSearch(q, (items: PlaceDocument[], status: string) => {
          clearTimeout(timer)
          if (status === maps.services.Status.OK) resolve(items)
          else if (status === maps.services.Status.ZERO_RESULT) resolve([])
          else reject(new Error("학교 검색에 실패했어요. 다시 시도해주세요."))
        }, options)
      }), query, categoryGroupCode)
    },
    searchAddress(query: string) {
      const q = query.trim().slice(0, 200)
      if (!q) return Promise.resolve([])
      const maps = k.current
      if (!ready || !maps?.services) return Promise.reject(new Error("지도를 아직 불러오는 중이에요."))
      return new Promise<AddressResult[]>((resolve, reject) => {
        new maps.services.Geocoder().addressSearch(
          q,
          (res: Kakao[], status: string) => {
            const S = maps.services.Status
            if (status === S.OK)
              resolve(
                res
                  .slice(0, 5)
                  .map((r) => ({ address: r.address_name, roadAddress: r.road_address?.address_name ?? null, lat: Number(r.y), lng: Number(r.x) }))
                  .filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng)),
              )
            else if (status === S.ZERO_RESULT) resolve([])
            else reject(new Error("주소 검색에 실패했어요"))
          },
          { size: 5 },
        )
      })
    },
    moveTo(p, lv) {
      const maps = k.current
      if (!maps || !map.current) return
      map.current.setCenter(new maps.LatLng(p.lat, p.lng))
      if (lv) map.current.setLevel(lv)
    },
  }))

  return <View ref={el} style={{ height, width: "100%", borderRadius: radius.card, overflow: "hidden", borderWidth: 1, borderColor: color.border, backgroundColor: color.bgSubtle }} />
})

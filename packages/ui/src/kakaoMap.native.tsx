// 카카오 지도(Android·iOS): react-native-webview 안에서 카카오 지도 JavaScript SDK(공식 Web API)를 연다.
// 공식: https://apis.map.kakao.com/web/guide/ (autoload=false + kakao.maps.load, libraries=services 로 주소 검색)
//       https://docs.expo.dev/versions/latest/sdk/webview/ (Expo SDK 57: react-native-webview 13.16.1)
// - 키는 공개 JavaScript 키만. SDK는 문서 원점(baseUrl = origin)이 카카오 콘솔 [앱] > [플랫폼 키] > [JavaScript 키] > [JavaScript SDK 도메인]에 등록돼 있어야 열린다.
// - 앱 → 지도: injectJavaScript로 window.__ownd(명령). 지도 → 앱: ReactNativeWebView.postMessage(JSON).
// - 지도가 열리지 않으면(키·도메인·네트워크) onError로 알린다. 부모가 간이 지도로 바꾸고 이유를 보여 준다.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react"
import { View } from "react-native"
import { WebView, type WebViewMessageEvent } from "react-native-webview"
import type { AddressResult, KakaoMapHandle, KakaoMapProps } from "./kakaoMapTypes"
import { color, radius } from "./tokens"
import { searchNearbyPlaces, searchKeywordPlaces as searchKakaoKeywordPlaces, type PlaceDocument } from "./kakaoPlaces"

export const KAKAO_NATIVE_MAP_SUPPORTED = true
/** 이 플랫폼에서 KakaoMap이 실제 지도를 그리는지(웹·네이티브 모두 true) */
export const KAKAO_MAP_SUPPORTED = true

function html(apiKey: string, center: { lat: number; lng: number }, level: number): string {
  // 키·좌표는 JSON으로만 끼워 넣는다(문자열 이어붙이기 금지)
  const boot = JSON.stringify({ apiKey, center, level, accent: color.accent, muted: color.textSecondary, bg: color.bg })
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body,#map{margin:0;padding:0;width:100%;height:100%;background:#F7F7F5}</style></head><body><div id="map"></div>
<script>
(function(){
  var B = ${boot};
  function post(m){ try { window.ReactNativeWebView.postMessage(JSON.stringify(m)); } catch(e){} }
  var map=null, overlays=[], pickPin=null, mePin=null, pickable=false;
  function dot(fill, stroke, size){ var d=document.createElement('div'); d.style.cssText='width:'+size+'px;height:'+size+'px;border-radius:50%;background:'+fill+';border:2px solid '+stroke+';box-shadow:0 1px 3px rgba(0,0,0,.3)'; return d; }
  function clear(){ for (var i=0;i<overlays.length;i++) overlays[i].setMap(null); overlays=[]; }
  function idle(){ var c=map.getCenter(), b=map.getBounds(), ne=b.getNorthEast();
    var R=6371, dLat=(ne.getLat()-c.getLat())*Math.PI/180, dLng=(ne.getLng()-c.getLng())*Math.PI/180;
    var h=Math.pow(Math.sin(dLat/2),2)+Math.cos(c.getLat()*Math.PI/180)*Math.cos(ne.getLat()*Math.PI/180)*Math.pow(Math.sin(dLng/2),2);
    post({type:'idle', center:{lat:c.getLat(), lng:c.getLng()}, radiusKm: 2*R*Math.asin(Math.sqrt(h)), level: map.getLevel()}); }
  var cmds = {
    markers: function(list){ if(!map) return; clear(); var k=kakao.maps;
      list.forEach(function(m){ var el=dot(m.tone==='muted'?B.bg:B.accent, m.tone==='muted'?B.muted:B.bg, 16); el.setAttribute('role','button'); el.setAttribute('aria-label', m.title);
        el.onclick=function(){ post({type:'marker', id:m.id}); };
        var o=new k.CustomOverlay({ position:new k.LatLng(m.lat,m.lng), content:el, yAnchor:0.5, xAnchor:0.5, clickable:true }); o.setMap(map); overlays.push(o); }); },
    fit: function(list){ if(!map||list.length<2) return; var b=new kakao.maps.LatLngBounds(); list.forEach(function(m){ b.extend(new kakao.maps.LatLng(m.lat,m.lng)); }); map.setBounds(b); },
    move: function(p){ if(!map) return; map.setCenter(new kakao.maps.LatLng(p.lat,p.lng)); if(p.level) map.setLevel(p.level); },
    pickable: function(on){ pickable=!!on; },
    picked: function(p){ if(!map) return; if(pickPin){ pickPin.setMap(null); pickPin=null; } if(!p) return; pickPin=new kakao.maps.Marker({ position:new kakao.maps.LatLng(p.lat,p.lng) }); pickPin.setMap(map); },
    me: function(p){ if(!map) return; if(mePin){ mePin.setMap(null); mePin=null; } if(!p) return; mePin=new kakao.maps.CustomOverlay({ position:new kakao.maps.LatLng(p.lat,p.lng), content:dot('#2383E2','#FFFFFF',12), yAnchor:0.5, xAnchor:0.5 }); mePin.setMap(map); },
    places: function(q){ if(!map||!kakao.maps.services){ post({type:'places', id:q.id, error:'지도 SDK가 준비되지 않았어요'}); return; }
      new kakao.maps.services.Places().keywordSearch(q.query, function(res, status){
        var S=kakao.maps.services.Status;
        if(status===S.OK) post({type:'places', id:q.id, items:res});
        else if(status===S.ZERO_RESULT) post({type:'places', id:q.id, items:[]});
        else post({type:'places', id:q.id, error:'장소 검색에 실패했어요. 다시 시도해주세요.'});
      }, q.options); },
    search: function(q){ if(!map||!kakao.maps.services){ post({type:'search', id:q.id, error:'지도 SDK가 준비되지 않았어요'}); return; }
      new kakao.maps.services.Geocoder().addressSearch(q.query, function(res, status){
        var S=kakao.maps.services.Status;
        if (status===S.OK) post({type:'search', id:q.id, items: res.slice(0,5).map(function(r){ return { address:r.address_name, roadAddress:(r.road_address&&r.road_address.address_name)||null, lat:Number(r.y), lng:Number(r.x) }; })});
        else if (status===S.ZERO_RESULT) post({type:'search', id:q.id, items:[]});
        else post({type:'search', id:q.id, error:'주소 검색에 실패했어요'}); }, { size: 5 }); }
  };
  window.__ownd = function(name, arg){ try { cmds[name] && cmds[name](arg); } catch(e){ post({type:'error', message:String(e && e.message || e)}); } };
  var s=document.createElement('script');
  s.src='https://dapi.kakao.com/v2/maps/sdk.js?autoload=false&libraries=services&appkey='+encodeURIComponent(B.apiKey);
  s.onerror=function(){ post({type:'error', message:'카카오 지도 스크립트를 불러오지 못했어요(네트워크)'}); };
  s.onload=function(){
    if(!window.kakao||!kakao.maps||!kakao.maps.load){ post({type:'error', message:'카카오 지도 SDK가 열리지 않았어요(키 또는 JavaScript SDK 도메인 등록 확인)'}); return; }
    kakao.maps.load(function(){
      map=new kakao.maps.Map(document.getElementById('map'), { center:new kakao.maps.LatLng(B.center.lat,B.center.lng), level:B.level });
      kakao.maps.event.addListener(map,'idle',idle);
      kakao.maps.event.addListener(map,'click',function(e){ if(!pickable) return; var p={lat:e.latLng.getLat(), lng:e.latLng.getLng()}; cmds.picked(p); post({type:'pick', point:p}); });
      post({type:'ready'}); idle();
    });
  };
  document.head.appendChild(s);
})();
</script></body></html>`
}

export const KakaoMap = forwardRef<KakaoMapHandle, KakaoMapProps>(function KakaoMap(props, ref) {
  const { apiKey, origin, center, level = 5, markers = [], autoFit = true, pickable = false, picked = null, me = null, height } = props
  const web = useRef<WebView>(null)
  const [ready, setReady] = useState(false)
  const pendingPlaces = useRef(new Map<string, { resolve: (r: PlaceDocument[]) => void; reject: (e: Error) => void }>())
  const pending = useRef(new Map<string, { resolve: (r: AddressResult[]) => void; reject: (e: Error) => void }>())
  const cb = useRef(props)
  cb.current = props
  // 처음 문서만 center·level로 만든다(이후 이동은 명령으로) — center가 바뀔 때마다 WebView를 다시 만들지 않게
  const source = useMemo(() => ({ html: html(apiKey, center, level), baseUrl: origin }), [apiKey, origin]) // eslint-disable-line react-hooks/exhaustive-deps
  const send = (name: string, arg: unknown) => web.current?.injectJavaScript(`window.__ownd && window.__ownd(${JSON.stringify(name)}, ${JSON.stringify(arg)}); true;`)

  const markerKey = markers.map((m) => `${m.id}:${m.lat}:${m.lng}:${m.tone ?? ""}`).join("|")
  useEffect(() => {
    if (!ready) return
    send("markers", markers)
    if (autoFit) send("fit", markers)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, markerKey, autoFit])
  useEffect(() => {
    if (ready && !autoFit) send("move", center)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, autoFit, center.lat, center.lng])
  useEffect(() => {
    if (ready) send("pickable", pickable)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, pickable])
  useEffect(() => {
    if (ready) send("picked", picked)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, picked?.lat, picked?.lng])
  useEffect(() => {
    if (ready) send("me", me)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, me?.lat, me?.lng])

  useImperativeHandle(ref, () => ({
    searchPlaces(query, searchCenter, radiusKm) {
      if (!ready) return Promise.reject(new Error("지도를 아직 불러오는 중이에요."))
      return searchNearbyPlaces((q, options) => new Promise((resolve, reject) => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
        pendingPlaces.current.set(id, { resolve, reject })
        send("places", { id, query: q, options })
        setTimeout(() => {
          const p = pendingPlaces.current.get(id)
          if (!p) return
          pendingPlaces.current.delete(id)
          p.reject(new Error("장소 검색 응답이 없어요. 다시 시도해주세요."))
        }, 10000)
      }), query, searchCenter, radiusKm)
    },
    searchKeywordPlaces(query, categoryGroupCode) {
      if (!ready) return Promise.reject(new Error("지도를 아직 불러오는 중이에요."))
      return searchKakaoKeywordPlaces((q, options) => new Promise((resolve, reject) => {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
        pendingPlaces.current.set(id, { resolve, reject })
        send("places", { id, query: q, options })
        setTimeout(() => {
          const pending = pendingPlaces.current.get(id)
          if (!pending) return
          pendingPlaces.current.delete(id)
          pending.reject(new Error("학교 검색 응답이 없어요. 다시 시도해주세요."))
        }, 10000)
      }), query, categoryGroupCode)
    },
    searchAddress(query: string) {
      const q = query.trim()
      if (!q) return Promise.resolve([])
      if (!ready) return Promise.reject(new Error("지도를 아직 불러오는 중이에요."))
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`
      return new Promise<AddressResult[]>((resolve, reject) => {
        pending.current.set(id, { resolve, reject })
        send("search", { id, query: q.slice(0, 200) })
        setTimeout(() => {
          const p = pending.current.get(id)
          if (p) {
            pending.current.delete(id)
            p.reject(new Error("주소 검색 응답이 없어요. 네트워크를 확인해주세요."))
          }
        }, 10000)
      })
    },
    moveTo(p, lv) {
      send("move", { lat: p.lat, lng: p.lng, level: lv })
    },
  }))

  const onMessage = (e: WebViewMessageEvent) => {
    let m: { type?: string; [k: string]: unknown }
    try {
      m = JSON.parse(e.nativeEvent.data)
    } catch {
      return
    }
    const c = cb.current
    switch (m.type) {
      case "ready":
        setReady(true)
        c.onReady?.()
        break
      case "error":
        c.onError?.(String(m.message ?? "지도 오류"))
        break
      case "marker":
        c.onMarkerPress?.(String(m.id))
        break
      case "idle":
        c.onIdle?.(m as never)
        break
      case "pick":
        c.onPick?.(m.point as never)
        break
      case "places": {
        const p = pendingPlaces.current.get(String(m.id))
        if (!p) break
        pendingPlaces.current.delete(String(m.id))
        if (m.error) p.reject(new Error(String(m.error)))
        else p.resolve(Array.isArray(m.items) ? m.items as PlaceDocument[] : [])
        break
      }
      case "search": {
        const p = pending.current.get(String(m.id))
        if (!p) break
        pending.current.delete(String(m.id))
        if (m.error) p.reject(new Error(String(m.error)))
        else p.resolve((m.items as AddressResult[]).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lng)))
        break
      }
    }
  }

  return (
    <View style={{ height, borderRadius: radius.card, overflow: "hidden", borderWidth: 1, borderColor: color.border, backgroundColor: color.bgSubtle }}>
      <WebView
        ref={web}
        source={source}
        originWhitelist={["*"]}
        onMessage={onMessage}
        javaScriptEnabled
        domStorageEnabled
        // 지도 안 링크(카카오 로고 등)는 앱 밖으로 나가지 않게 막는다
        onShouldStartLoadWithRequest={(r) => r.url === "about:blank" || r.url.startsWith(origin) || r.url.startsWith("https://dapi.kakao.com/") || r.url.startsWith("https://t1.daumcdn.net/") || r.url.startsWith("data:")}
        setSupportMultipleWindows={false}
        nestedScrollEnabled
        onError={(ev) => cb.current.onError?.(`지도 화면 오류: ${ev.nativeEvent.description}`)}
        style={{ backgroundColor: color.bgSubtle }}
      />
    </View>
  )
})

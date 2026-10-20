// 카카오 지도 설정(두 앱 같은 규칙). 공개 JavaScript 키만 쓴다: 빌드 공개 설정(EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY) → 없으면 서버 공개 설정(/api/public/config).
// WebView 문서 원점(카카오 콘솔 [앱] > [플랫폼 키] > [JavaScript 키] > [JavaScript SDK 도메인]에 등록해야 하는 값): EXPO_PUBLIC_KAKAO_MAP_ORIGIN → 없으면 API 원점.
import { useEffect, useState } from "react"
import { Platform } from "react-native"
import { KAKAO_MAP_SUPPORTED } from "@ownd/ui"

export interface KakaoMapConfig {
  state: "loading" | "ready" | "unavailable"
  apiKey: string | null
  origin: string
  /** unavailable일 때 화면에 보여 줄 이유 */
  reason: string | null
}

export function createKakaoMapConfig(o: { buildKey: string | null; originOverride: string | undefined; apiBaseUrl: string; serverKey: () => Promise<string | null> }) {
  // 웹 미리보기는 페이지 주소가 곧 원점(예: http://localhost:8081 — 콘솔에 등록됨)
  const webOrigin = Platform.OS === "web" ? (globalThis as { location?: { origin?: string } }).location?.origin : undefined
  const origin = (webOrigin || o.originOverride || o.apiBaseUrl.replace(/\/api\/?$/, "")).replace(/\/$/, "")
  let serverKey: Promise<string | null> | null = null
  const keyFromServer = () => {
    serverKey ??= o.serverKey().catch(() => {
      serverKey = null
      return null
    })
    return serverKey
  }

  /** 카카오 지도 설정(Android·iOS = WebView, 웹 미리보기 = 페이지에서 직접 — 둘 다 @ownd/ui KakaoMap) */
  return function useKakaoMapConfig(): KakaoMapConfig {
    const native = KAKAO_MAP_SUPPORTED
    const [key, setKey] = useState<string | null | undefined>(native ? (o.buildKey ?? undefined) : null)
    useEffect(() => {
      if (!native || key !== undefined) return
      let alive = true
      void keyFromServer().then((k) => alive && setKey(k))
      return () => {
        alive = false
      }
    }, [native, key])
    const base = { apiKey: null, origin }
    if (!native) return { ...base, state: "unavailable", reason: null }
    if (key === undefined) return { ...base, state: "loading", reason: null }
    if (!key) return { ...base, state: "unavailable", reason: "카카오 지도 키가 설정되지 않았어요" }
    if (!/^https?:\/\/[^/\s]+$/.test(origin)) return { ...base, state: "unavailable", reason: "지도 원점(API 주소)이 올바르지 않아요" }
    return { state: "ready", apiKey: key, origin, reason: null }
  }
}

// 카카오 지도 설정(@ownd/app createKakaoMapConfig). 빌드 공개 키·원점은 앱에서 읽는다.
import { createKakaoMapConfig } from "@ownd/app"
import { API_BASE_URL, api } from "./api"

export const useKakaoMapConfig = createKakaoMapConfig({
  buildKey: process.env.EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY || null,
  originOverride: process.env.EXPO_PUBLIC_KAKAO_MAP_ORIGIN,
  apiBaseUrl: API_BASE_URL,
  serverKey: () => api.publicConfig().then((c) => c.maps.kakaoJavascriptKey),
})

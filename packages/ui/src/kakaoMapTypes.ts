// 카카오 지도 공용 타입. 구현: kakaoMap.native.tsx(Android·iOS — WebView 안 JS SDK), kakaoMap.tsx(웹 미리보기 — 페이지에서 JS SDK 직접).
export interface MapPoint {
  lat: number
  lng: number
}

export interface KakaoMapMarker {
  id: string
  lat: number
  lng: number
  title: string
  /** accent = 오운디 직접 예약 시설(파랑), muted = 외부 기관·정보 */
  tone?: "accent" | "muted"
}

/** 주소 검색 결과(카카오 지도 JS SDK services.Geocoder.addressSearch). 좌표는 카카오가 돌려준 값 그대로 */
export interface AddressResult {
  address: string
  roadAddress: string | null
  lat: number
  lng: number
}

export interface KakaoMapIdle {
  center: MapPoint
  /** 현재 보이는 영역의 중심→모서리 거리(km) */
  radiusKm: number
  level: number
}

export interface KakaoPlaceResult extends MapPoint {
  id: string
  name: string
  address: string
  roadAddress: string | null
  lotAddress: string | null
  phone: string | null
  category: string
  distanceKm: number | null
  url: string | null
}

export interface KakaoMapHandle {
  /** 현재 지도 주변의 실제 장소(공공·민간)를 조회. 결과는 화면에서만 사용한다. */
  searchPlaces(query: string, center: MapPoint, radiusKm: number): Promise<KakaoPlaceResult[]>
  /** 위치 제한 없는 Kakao Places 키워드 검색. categoryGroupCode는 Kakao 장소 분류 코드(SC4=학교) */
  searchKeywordPlaces(query: string, categoryGroupCode?: string): Promise<KakaoPlaceResult[]>
  /** 주소 → 후보 좌표(최대 5). 지도 SDK가 준비되지 않았으면 오류 */
  searchAddress(query: string): Promise<AddressResult[]>
  /** 지도 중심 이동(사용자 위치 등) */
  moveTo(p: MapPoint, level?: number): void
}

export interface KakaoMapProps {
  /** 카카오 JavaScript 키(공개 키, 카카오 콘솔 JavaScript SDK 도메인으로 제한). REST·어드민 키 금지 */
  apiKey: string
  /** (네이티브) WebView 문서 원점(baseUrl). 카카오 콘솔 [앱] > [플랫폼 키] > [JavaScript 키] > [JavaScript SDK 도메인]에 등록된 값이어야 SDK가 열린다. 웹은 페이지 주소가 원점이라 쓰지 않는다 */
  origin: string
  center: MapPoint
  level?: number
  markers?: KakaoMapMarker[]
  /** false면 결과 핀 대신 지정한 검색 중심을 유지한다. */
  autoFit?: boolean
  /** 위치 고르기 모드: 지도를 누르면 그 자리에 핀 → onPick */
  pickable?: boolean
  picked?: MapPoint | null
  /** 사용자 현재 위치 점 */
  me?: MapPoint | null
  height: number
  onMarkerPress?: (id: string) => void
  onIdle?: (v: KakaoMapIdle) => void
  onPick?: (p: MapPoint) => void
  onReady?: () => void
  onError?: (message: string) => void
}

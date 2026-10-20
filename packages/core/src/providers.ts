// 외부 데이터 제공자 설정. 변수 이름은 루트 .env.example과 1:1로 같다(PROVIDER_ENV_KEYS로 검사).
// - 빈 값 = 미발급/미사용 → "disabled". 형식이 틀리면 "invalid"(이유만, 값은 노출하지 않음).
// - 비밀값은 서버 프로세스 안에서만 쓴다. 화면·API·로그로 내보내는 것은 providerStatus()의 상태 요약뿐이다.
// - 예외: EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY는 브라우저에 공개되는 카카오 JavaScript 키다. 카카오 콘솔의 JavaScript SDK 도메인 등록으로 제한한다.
// - KAKAO_MAPS_REST_API_KEY(서버 전용)와 EXPO_PUBLIC_KAKAO_MAPS_NATIVE_APP_KEY(네이티브 SDK 미설치)는 상태만 내보낸다.

export type ProviderState = "disabled" | "configured" | "invalid"

export interface ProviderInfo {
  state: ProviderState
  /** 화면·문서용 한 줄 설명(비밀값 없음) */
  note: string
}

/** 코드가 읽는 제공자 변수 이름. .env.example과 일치해야 한다(테스트로 검사) */
export const PROVIDER_ENV_KEYS = [
  "OWND_ESHARE_SPORTS_LIST_API_KEY",
  "OWND_ESHARE_RESOURCE_DETAIL_API_KEY",
  "OWND_ESHARE_CLASSIFICATION_API_KEY",
  "OWND_ESHARE_AGENCY_API_KEY",
  "OWND_ESHARE_PARKING_LIST_API_KEY",
  "OWND_ESHARE_SPORTS_PROGRAM_LIST_API_KEY",
  "OWND_ESHARE_RESOURCE_LIST_API_KEY",
  "OWND_DATA_GO_KR_SERVICE_KEY",
  "OWND_YEONSU_SPORTS_BUSINESS_API_URL",
  "EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY",
  "KAKAO_MAPS_REST_API_KEY",
  "EXPO_PUBLIC_KAKAO_MAPS_NATIVE_APP_KEY",
] as const

/** 공유누리 서비스(공식 목록 순번 svcNo와 경로). 공식 문서: https://www.eshare.go.kr/OpenApi/Info/list.do */
export const ESHARE_SERVICES = {
  sportsList: { envKey: "OWND_ESHARE_SPORTS_LIST_API_KEY", svcNo: 14, label: "공유자원 체육시설 목록" },
  parkingList: { envKey: "OWND_ESHARE_PARKING_LIST_API_KEY", svcNo: 15, label: "공유자원 주차장 목록" },
  educationList: { envKey: "OWND_ESHARE_SPORTS_PROGRAM_LIST_API_KEY", svcNo: 18, label: "공유자원 교육·강좌 목록" },
  resourceList: { envKey: "OWND_ESHARE_RESOURCE_LIST_API_KEY", svcNo: 1, label: "공유자원 목록(전체 분류)" },
  resourceDetail: { envKey: "OWND_ESHARE_RESOURCE_DETAIL_API_KEY", svcNo: 2, label: "상세 공유자원 정보" },
  classification: { envKey: "OWND_ESHARE_CLASSIFICATION_API_KEY", svcNo: 4, label: "자원분류목록" },
  agency: { envKey: "OWND_ESHARE_AGENCY_API_KEY", svcNo: 3, label: "자원 관리기관 정보" },
} as const
export type EshareService = keyof typeof ESHARE_SERVICES

export interface ProvidersConfig {
  eshare: Record<EshareService, { key: string | null; info: ProviderInfo }>
  yeonsuApi: { serviceKey: string | null; url: string | null; info: ProviderInfo }
  kakaoJavascript: { key: string | null; info: ProviderInfo }
  kakaoRest: { key: string | null; info: ProviderInfo }
  /** 앱은 카카오 JS 지도를 WebView로 연다(네이티브 지도 SDK 미사용) — 키 값은 들고 있지 않고 상태만 */
  kakaoNative: { info: ProviderInfo }
}

function val(env: Record<string, string | undefined>, k: string): string | null {
  const v = env[k]?.trim()
  return v ? v : null
}

/** API 키 형식 검사: 공백·줄바꿈·제어문자 금지, 너무 짧거나 긴 값 거부(값은 메시지에 넣지 않음) */
function keyInfo(v: string | null, label: string): ProviderInfo {
  if (!v) return { state: "disabled", note: `${label}: 미설정` }
  if (/\s/.test(v) || v.length < 8 || v.length > 512) return { state: "invalid", note: `${label}: 키 형식이 올바르지 않아요(공백·길이)` }
  return { state: "configured", note: `${label}: 설정됨` }
}

/** data.go.kr 자동 API 주소는 사용자가 승인 화면에서 확인한 값만 받는다. 형식만 검사하고 경로를 만들어 내지 않는다 */
export function validateDataGoKrUrl(url: string | null): { ok: boolean; reason?: string } {
  if (!url) return { ok: false, reason: "미설정" }
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return { ok: false, reason: "URL 형식 오류" }
  }
  if (u.protocol !== "https:") return { ok: false, reason: "https만 허용" }
  if (!/(^|\.)data\.go\.kr$|(^|\.)odcloud\.kr$/.test(u.hostname)) return { ok: false, reason: "data.go.kr 계열 호스트가 아님" }
  if (u.searchParams.has("serviceKey")) return { ok: false, reason: "주소에 serviceKey를 넣지 말고 OWND_DATA_GO_KR_SERVICE_KEY로 분리" }
  return { ok: true }
}

export function loadProviders(env: Record<string, string | undefined> = process.env): ProvidersConfig {
  const eshare = Object.fromEntries(
    (Object.keys(ESHARE_SERVICES) as EshareService[]).map((s) => {
      const spec = ESHARE_SERVICES[s]
      const key = val(env, spec.envKey)
      return [s, { key, info: keyInfo(key, spec.label) }]
    }),
  ) as ProvidersConfig["eshare"]

  const serviceKey = val(env, "OWND_DATA_GO_KR_SERVICE_KEY")
  const url = val(env, "OWND_YEONSU_SPORTS_BUSINESS_API_URL")
  let yeonsuInfo: ProviderInfo
  if (!serviceKey && !url) yeonsuInfo = { state: "disabled", note: "연수구 체육시설업 자동 API: 미설정(CSV 가져오기는 키 불필요)" }
  else {
    const k = keyInfo(serviceKey, "data.go.kr 서비스 키")
    const u = validateDataGoKrUrl(url)
    yeonsuInfo =
      k.state === "configured" && u.ok
        ? { state: "configured", note: "연수구 체육시설업 자동 API: 설정됨(응답 형식 실제 확인 전)" }
        : { state: "invalid", note: `연수구 체육시설업 자동 API: ${k.state !== "configured" ? k.note : `주소 ${u.reason}`}` }
  }
  const js = val(env, "EXPO_PUBLIC_KAKAO_MAPS_JAVASCRIPT_KEY")
  const rest = val(env, "KAKAO_MAPS_REST_API_KEY")
  const native = keyInfo(val(env, "EXPO_PUBLIC_KAKAO_MAPS_NATIVE_APP_KEY"), "카카오 네이티브 앱 키(Android·iOS)")
  return {
    eshare,
    yeonsuApi: { serviceKey, url, info: yeonsuInfo },
    kakaoJavascript: { key: js, info: keyInfo(js, "카카오 웹 지도(JavaScript 키)") },
    kakaoRest: { key: rest, info: keyInfo(rest, "카카오 로컬 주소 검색(서버 REST 키)") },
    kakaoNative: { info: { ...native, note: `${native.note} — 미사용(앱은 JavaScript 키로 WebView 지도)` } },
  }
}

/** 외부로 내보내도 되는 상태 요약(비밀값 없음) */
export function providerStatus(p: ProvidersConfig) {
  return {
    eshare: Object.fromEntries((Object.keys(p.eshare) as EshareService[]).map((s) => [s, p.eshare[s].info])),
    yeonsuSportsBusinessApi: p.yeonsuApi.info,
    yeonsuSportsBusinessCsv: { state: "configured" as ProviderState, note: "CSV 가져오기: 키 불필요(파일 경로로 실행)" },
    kakaoWebMap: p.kakaoJavascript.info,
    kakaoRest: p.kakaoRest.info,
    kakaoNative: p.kakaoNative.info,
  }
}

/** 평면 상태 목록(앱 표시용): "eshare.sportsList" 같은 키 */
export function flatProviderStatus(p: ProvidersConfig): Record<string, ProviderInfo> {
  const st = providerStatus(p)
  const out: Record<string, ProviderInfo> = {}
  for (const [k, v] of Object.entries(st.eshare)) out[`eshare.${k}`] = v
  for (const [k, v] of Object.entries(st)) if (k !== "eshare") out[k] = v as ProviderInfo
  return out
}

/** URL 경로·쿼리에 들어간 키를 가린다(로그·오류 메시지용) */
export function maskSecrets(text: string, secrets: Array<string | null | undefined>): string {
  let out = text
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join(`${s.slice(0, 2)}***`)
  return out.replace(/(serviceKey|key|apikey|api_key)=([^&\s]+)/gi, (_m, k) => `${k}=***`)
}

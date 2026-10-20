// 홈 검색 규칙. 화면에는 조건을 보여 주지 않는다(보이는 변화는 목록 재정렬).
//  1) 엔터 → 입력 문장에서 장소 검색어·종목을 정해 장소 검색(오운디·공공 + 카카오)  placeQueryFromText
//  2) 받은 장소를 서버 홈 검색(POST /search/home)에 보내 Jev 점수로 순서를 바꾼다
//     서버는 같은 요청에서 대화·턴·조건(파서+Jev 분류)·실행·장소 후보·후보 공급 요약을 기록한다(services/homeSearch.ts)
import type { ConditionState, GeoPoint, PlaceRankInput, PlaceSummary } from "@ownd/core/contract"
import { REGIONS, SPORTS } from "@ownd/core/contract"
import type { KakaoPlaceResult } from "@ownd/ui"

/** 장소 검색에 쓰는 값 */
export interface PlaceQuerySpec {
  /** 사용자가 입력한 문장(결과 상자 머리글) */
  text: string
  /** 카카오 장소 검색어 */
  kakaoQuery: string
  /** 조건에 맞는 후보도 확보해 원래 후보와 중복 제거 후 Jev로 재정렬 */
  kakaoQueries: string[]
  /** 오운디·공공 시설 이름 검색어(조건으로 해석된 문장이면 null → 종목으로 찾는다) */
  storedQuery: string | null
  /** 오운디·공공 시설 종목 코드 */
  sport: string | null
  /** "공공" 검색: 공공 시설만 찾는다(카카오·오운디 시설 제외) */
  publicOnly: boolean
}

/** 문장에 "공공"(공공시설만 보여 달라는 뜻)이 들어 있는지 */
export const mentionsPublic = (text: string): boolean => text.includes("공공")

/** 종목이 없을 때 카카오 검색어 */
const DEFAULT_KAKAO_QUERY = "체육시설"

const active = (conds: ConditionState[]) => conds.filter((c) => c.version.status === "ACTIVE")

/** 종목 코드 → 카카오 검색어: 사용자가 쓴 말이 있으면 그대로, 없으면 라벨(라벨이 동의어가 아니면 가장 짧은 동의어) */
export function sportKeyword(code: string, text: string): string {
  const s = SPORTS[code]
  if (!s) return DEFAULT_KAKAO_QUERY
  const used = s.synonyms.filter((w) => text.includes(w)).sort((a, b) => b.length - a.length)[0]
  if (used) return used
  if (s.synonyms.includes(s.label)) return s.label
  return [...s.synonyms].filter((w) => /[가-힣]/.test(w)).sort((a, b) => a.length - b.length)[0] ?? s.label
}

/**
 * 턴 결과로 장소 검색 값을 정한다.
 * - 종목 조건이 있으면 그 종목으로(카카오는 종목 이름, 오운디·공공은 종목 코드)
 * - 이번 문장이 조건으로 하나도 해석되지 않았으면(시설 이름 등) 문장 그대로 이름 검색
 * - 종목 없이 다른 조건만 생겼으면(“시원한 곳” 등) 이전 장소 검색을 유지하고 순서만 바꾼다
 * - 대화형 검색이 실패하면(turn=null) 문장 그대로 검색
 */
export function placeQueryFromTurn(text: string, turn: { conditions: ConditionState[]; transitions: unknown[] } | null, prev: PlaceQuerySpec | null): PlaceQuerySpec {
  if (!turn) return { text, kakaoQuery: text, kakaoQueries: [text], storedQuery: text, sport: null, publicOnly: false }
  const sport = active(turn.conditions).find((c) => c.condition.facet === "sport")
  const code = sport ? (Array.isArray(sport.version.payload.value) ? String(sport.version.payload.value[0]) : String(sport.version.payload.value)) : null
  if (code) {
    const keyword = sportKeyword(code, text)
    const child = active(turn.conditions).some((c) => c.condition.facet === "child_friendly" && !c.version.payload.negated)
    return { text, kakaoQuery: keyword, kakaoQueries: child ? [keyword, `어린이 ${keyword}`, `유소년 ${keyword}`] : [keyword], storedQuery: null, sport: code, publicOnly: false }
  }
  if (!turn.transitions.length) return { text, kakaoQuery: text, kakaoQueries: [text], storedQuery: text, sport: null, publicOnly: false }
  if (prev) return { ...prev, text }
  return { text, kakaoQuery: DEFAULT_KAKAO_QUERY, kakaoQueries: [DEFAULT_KAKAO_QUERY], storedQuery: null, sport: null, publicOnly: false }
}

/** 후보를 모을 검색어만 정한다. 선호·우선순위 해석과 정렬은 전부 Jev가 한다. */
const sportsIn = (text: string) => Object.entries(SPORTS).filter(([, s]) => s.synonyms.some((word) => text.toLowerCase().includes(word.toLowerCase())))

/** 문장에 종목(장소 종류)이 들어 있는지 */
export const mentionsSport = (text: string): boolean => sportsIn(text).length > 0

export function placeQueryFromText(text: string, prev: PlaceQuerySpec | null): PlaceQuerySpec {
  const sports = sportsIn(text)
  const sport = sports.length === 1 ? sports[0][0] : sports.length ? null : prev?.sport ?? null
  const keywords = sports.length ? sports.map(([code]) => sportKeyword(code, text)) : prev ? [prev.kakaoQuery] : [text]
  const child = /어린이|유소년|주니어|아이(?:들)?(?:랑|와|도)/.test(text)
  const kakaoQueries = [...new Set(keywords.flatMap((q) => child ? [q, `어린이 ${q}`, `유소년 ${q}`] : [q]))].slice(0, 6)
  // "공공"이 들어간 문장은 이름 검색이 아니라 공공 시설 전체(종목이 있으면 그 종목)를 찾는다
  const isPublic = mentionsPublic(text)
  return { text, sport, kakaoQuery: keywords[0], kakaoQueries, storedQuery: sport || sports.length || isPublic ? null : prev?.storedQuery ?? text, publicOnly: isPublic || !!prev?.publicOnly }
}

/** 지역 조건이 있으면 그 지역 중심에서 찾는다 */
export function regionCenterOf(conds: ConditionState[]): GeoPoint | null {
  const region = active(conds).find((c) => c.condition.facet === "region")
  const code = region ? String(region.version.payload.value) : null
  return code && REGIONS[code] ? REGIONS[code].center : null
}

/** 재정렬 다시 요청할지 판단하는 조건 서명(ACTIVE 조건 버전 목록) */
export function conditionSignature(conds: ConditionState[]): string {
  return active(conds)
    .map((c) => c.version.conditionVersionId)
    .sort()
    .join(",")
}

export type HomePlaceEntry = { key: string; kind: "stored"; place: PlaceSummary } | { key: string; kind: "kakao"; place: KakaoPlaceResult }

/** 검색 결과 선택 동작: OWND 재고는 시설 화면, 외부 공개시설은 팝업 상세. */
export function homePlaceDetailMode(kind: PlaceSummary["kind"]): "facility" | "sheet" {
  return kind === "OWND_FACILITY" ? "facility" : "sheet"
}

export type PlaceSector = "공공" | "민간"
/** 공유누리·기관 예약 경로 자료는 공공, 체육시설업 등록 현황(민간 업체)은 민간 */
const PUBLIC_SOURCES = new Set(["ESHARE", "AGENCY_REGISTRY"])
/** 카카오 장소는 공공 여부를 따로 주지 않아 이름으로만 판단한다(운영 주체가 드러나는 말만) */
const PUBLIC_NAME = /공공|구립|시립|군립|도립|국립|국민체육센터|체육공원|구민|시민|시설공단|환경공단|도시공사|주민센터|행정복지센터/

/** 결과·상세에 붙이는 공공/민간 구분 */
export function storedPlaceSector(p: PlaceSummary): PlaceSector {
  if (p.kind === "OWND_FACILITY") return p.ownership === "PUBLIC" ? "공공" : "민간"
  return externalSourceSector(p.source)
}
export function externalSourceSector(source: string): PlaceSector {
  return PUBLIC_SOURCES.has(source) ? "공공" : "민간"
}
export function kakaoPlaceSector(k: Pick<KakaoPlaceResult, "name">): PlaceSector {
  return PUBLIC_NAME.test(k.name) ? "공공" : "민간"
}

/** 목록 기본 순서: 오운디·공공 시설 먼저, 그다음 카카오 장소(탐색과 같음). 공공 시설과 같은 곳인 카카오 장소는 뺀다 */
export function baseEntries(stored: PlaceSummary[], kakao: KakaoPlaceResult[]): HomePlaceEntry[] {
  const publicPlaces = stored.filter((p) => p.kind === "EXTERNAL_LISTING")
  const kakaoKept = kakao.filter((k) => !publicPlaces.some((p) => isSamePublicPlace(p, k)))
  return [...stored.map((p) => ({ key: `stored:${p.id}`, kind: "stored" as const, place: p })), ...kakaoKept.map((p) => ({ key: `kakao:${p.id}`, kind: "kakao" as const, place: p }))]
}

/** 같은 곳으로 보는 거리(이름도 맞아야 한다) */
const SAME_PLACE_KM = 0.3
/** 이름이 한쪽에 포함되지 않을 때 같은 곳으로 보는 공통 글자 수("테니스장" 같은 시설 종류 4글자만 같으면 다른 곳) */
const SAME_NAME_MIN_COMMON = 5
const normPlaceName = (s: string) => s.replace(/[\s()（）[\]·.,\-_]/g, "").toLowerCase()

function distanceKm(a: GeoPoint, b: GeoPoint): number {
  const rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad
  const dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)))
}

function longestCommonLength(a: string, b: string): number {
  let best = 0
  const prev = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    let diag = 0
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]
      prev[j] = a[i - 1] === b[j - 1] ? diag + 1 : 0
      if (prev[j] > best) best = prev[j]
      diag = up
    }
  }
  return best
}

/** 공공 시설과 카카오 장소가 같은 곳인지: 300m 안 + 이름 포함 또는 5글자 이상 공통 */
export function isSamePublicPlace(p: PlaceSummary, k: KakaoPlaceResult): boolean {
  if (!p.location || distanceKm(p.location, k) > SAME_PLACE_KM) return false
  const a = normPlaceName(p.name)
  const b = normPlaceName(k.name)
  if (a.length < 2 || b.length < 2) return false
  return a.includes(b) || b.includes(a) || longestCommonLength(a, b) >= SAME_NAME_MIN_COMMON
}

const regionCodeOfLabel = (label: string): string | null => Object.entries(REGIONS).find(([, r]) => r.label === label)?.[0] ?? null

export function toRankInput(e: HomePlaceEntry): PlaceRankInput {
  if (e.kind === "kakao") {
    const p = e.place
    return { key: e.key, source: "KAKAO", name: p.name, category: p.category || null, address: p.roadAddress ?? p.address ?? null, regionCode: null, sportCodes: [], distanceKm: p.distanceKm, minPriceKrw: null, facilityId: null }
  }
  const p = e.place
  if (p.kind === "OWND_FACILITY") {
    return { key: e.key, source: "OWND", name: p.name, category: null, address: null, regionCode: regionCodeOfLabel(p.regionLabel), sportCodes: p.sportCodes, distanceKm: p.distanceKm, minPriceKrw: p.minPriceKrw, facilityId: p.id }
  }
  return { key: e.key, source: "PUBLIC", name: p.name, category: p.operatorName, address: p.address, regionCode: regionCodeOfLabel(p.regionLabel), sportCodes: p.sportCodes, distanceKm: p.distanceKm, minPriceKrw: null, facilityId: null }
}

/** 문자열 지문(FNV-1a 32비트, 16진수). 같은 후보 목록이면 같은 값 → 같은 실행 키 */
export function fingerprint(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, "0")
}

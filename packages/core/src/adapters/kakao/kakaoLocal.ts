// 카카오 로컬 서버 어댑터: 주소 → 좌표(주소 검색 API, GET https://dapi.kakao.com/v2/local/search/address.json).
// 공식: https://developers.kakao.com/docs/ko/local/dev-guide (주소로 좌표 변환하기)
// - REST 키(KAKAO_MAPS_REST_API_KEY)는 서버 프로세스에서만 쓴다. Authorization 헤더(KakaoAK)로만 보내고 URL·앱·API 응답·로그에 넣지 않는다.
// - 자동 호출하지 않는다. CLI(npm run places:geocode)를 사람이 명시적으로 실행할 때만, 상한 개수 안에서 호출한다.
// - 위치를 추측하지 않는다: 정확 일치(analyze_type=exact) 결과가 하나이고 번지·건물번호까지 있는 주소(REGION_ADDR·ROAD_ADDR)일 때만 좌표를 돌려준다.

import type { GeoPoint } from "../../contract/entities.ts"
import { ExternalHttpError, requestJson, type FetchLike } from "../http/safeHttp.ts"

/** 주소 → 좌표 교체 지점(포트). 구현: KakaoAddressGeocoder / 테스트용 가짜 */
export interface AddressGeocoder {
  readonly provider: string
  geocode(address: string): Promise<{ location: GeoPoint; formattedAddress: string | null } | null>
}

interface KakaoAddressDoc {
  address_name?: string
  address_type?: string
  x?: string
  y?: string
  road_address?: { address_name?: string } | null
}

export class KakaoAddressGeocoder implements AddressGeocoder {
  readonly provider = "kakao-local-address"
  private readonly key: string
  private readonly fetchImpl?: FetchLike
  constructor(key: string, fetchImpl?: FetchLike) {
    if (!key) throw new ExternalHttpError("NOT_CONFIGURED", "KAKAO_MAPS_REST_API_KEY가 설정되지 않았어요")
    this.key = key
    this.fetchImpl = fetchImpl
  }
  async geocode(address: string) {
    const u = new URL("https://dapi.kakao.com/v2/local/search/address.json")
    u.searchParams.set("query", address)
    u.searchParams.set("analyze_type", "exact")
    const body = (await requestJson(u.toString(), { headers: { Authorization: `KakaoAK ${this.key}` } }, { fetchImpl: this.fetchImpl, secrets: [this.key], retries: 1 })) as {
      meta?: { total_count?: number }
      documents?: KakaoAddressDoc[]
    }
    if (!Array.isArray(body.documents)) throw new ExternalHttpError("BAD_RESPONSE", "카카오 주소 검색 응답에 documents가 없어요")
    // 결과 없음·여러 곳(모호)·지역/도로 단위(중심점)는 좌표로 쓰지 않는다
    if (body.documents.length !== 1) return null
    const d = body.documents[0]!
    if (d.address_type !== "REGION_ADDR" && d.address_type !== "ROAD_ADDR") return null
    const lng = Number(d.x)
    const lat = Number(d.y)
    if (!d.x || !d.y || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null
    return { location: { lat, lng }, formattedAddress: d.road_address?.address_name ?? d.address_name ?? null }
  }
}

// ── 주소 후보 검색(사장님 시설 주소 → 좌표 고르기) ─────────────
// 같은 공식 API(주소 검색)를 analyze_type=similar로 불러 최대 5개 후보를 돌려준다. 사람이 후보를 고르고 지도에서 확인한 뒤 저장한다.
// 좌표 정밀도(precision): BUILDING(지번·도로명 주소 = 번지·건물번호까지) / AREA(지역·도로 단위 — 중심점이라 시설 좌표로 쓰기 전에 지도에서 확인 필요).
export interface AddressCandidate {
  address: string
  roadAddress: string | null
  location: GeoPoint
  precision: "BUILDING" | "AREA"
}

export interface AddressSearch {
  readonly provider: string
  search(query: string): Promise<AddressCandidate[]>
}

export class KakaoAddressSearch implements AddressSearch {
  readonly provider = "kakao-local-address"
  private readonly key: string
  private readonly fetchImpl?: FetchLike
  constructor(key: string, fetchImpl?: FetchLike) {
    if (!key) throw new ExternalHttpError("NOT_CONFIGURED", "KAKAO_MAPS_REST_API_KEY가 설정되지 않았어요")
    this.key = key
    this.fetchImpl = fetchImpl
  }
  async search(query: string): Promise<AddressCandidate[]> {
    const u = new URL("https://dapi.kakao.com/v2/local/search/address.json")
    u.searchParams.set("query", query)
    u.searchParams.set("analyze_type", "similar")
    u.searchParams.set("size", "5")
    const body = (await requestJson(u.toString(), { headers: { Authorization: `KakaoAK ${this.key}` } }, { fetchImpl: this.fetchImpl, secrets: [this.key], retries: 1 })) as { documents?: KakaoAddressDoc[] }
    if (!Array.isArray(body.documents)) throw new ExternalHttpError("BAD_RESPONSE", "카카오 주소 검색 응답에 documents가 없어요")
    const out: AddressCandidate[] = []
    for (const d of body.documents.slice(0, 5)) {
      const lng = Number(d.x)
      const lat = Number(d.y)
      if (!d.x || !d.y || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || !d.address_name) continue
      out.push({
        address: d.address_name,
        roadAddress: d.road_address?.address_name ?? null,
        location: { lat, lng },
        precision: d.address_type === "REGION_ADDR" || d.address_type === "ROAD_ADDR" ? "BUILDING" : "AREA",
      })
    }
    return out
  }
}

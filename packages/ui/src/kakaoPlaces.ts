// 카카오 장소 조회 결과는 화면 메모리에서만 사용한다(DB·로컬 저장 없음).
import type { KakaoPlaceResult, MapPoint } from "./kakaoMapTypes.ts"

export interface PlaceDocument {
  id?: string
  place_name?: string
  x?: string
  y?: string
  distance?: string
  address_name?: string
  road_address_name?: string
  category_name?: string
  phone?: string
  place_url?: string
}

export interface KeywordSearchOptions {
  page: number
  size: number
  category_group_code?: string
}

export function normalizePlaces(documents: PlaceDocument[]): KakaoPlaceResult[] {
  return documents.flatMap((d) => {
    const lat = Number(d.y)
    const lng = Number(d.x)
    if (!d.id || !d.place_name || !d.x || !d.y || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return []
    const distance = d.distance ? Number(d.distance) : NaN
    const url = d.place_url?.replace(/^http:\/\//, "https://")
    return [{
      id: d.id, name: d.place_name, lat, lng,
      address: d.road_address_name || d.address_name || "",
      roadAddress: d.road_address_name || null,
      lotAddress: d.address_name || null,
      phone: d.phone?.trim() || null,
      category: d.category_name || "",
      distanceKm: Number.isFinite(distance) ? distance / 1000 : null,
      url: url && /^https:\/\/place\.map\.kakao\.com\/\d+$/.test(url) ? url : null,
    }]
  })
}

export async function searchKeywordPlaces(
  request: (query: string, options: KeywordSearchOptions) => Promise<PlaceDocument[]>,
  query: string,
  categoryGroupCode?: string,
): Promise<KakaoPlaceResult[]> {
  const text = query.trim().slice(0, 100)
  if (!text) return []
  const options: KeywordSearchOptions = { page: 1, size: 15, ...(categoryGroupCode ? { category_group_code: categoryGroupCode } : {}) }
  const documents = await request(text, options)
  return [...new Map(normalizePlaces(documents).map((place) => [place.id, place])).values()]
}

export async function searchNearbyPlaces(
  request: (query: string, options: { x: number; y: number; radius: number; size: number; sort: string }) => Promise<PlaceDocument[]>,
  query: string,
  center: MapPoint,
  radiusKm: number,
): Promise<KakaoPlaceResult[]> {
  const queries = query.trim() ? [query.trim().slice(0, 100)] : ["체육관", "헬스장", "체육센터"]
  const options = { x: center.lng, y: center.lat, radius: Math.min(20000, Math.max(500, Math.round(radiusKm * 1000))), size: 15, sort: "distance" }
  const documents = (await Promise.all(queries.map((q) => request(q, options)))).flat()
    .filter((d) => !/화장실|편의점|매점|주차장|카페|음식점|전기,전자/.test(`${d.place_name ?? ""} ${d.category_name ?? ""}`))
  return [...new Map(normalizePlaces(documents).map((p) => [p.id, p])).values()].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name, "ko"))
}

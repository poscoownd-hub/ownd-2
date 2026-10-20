// 홈 검색창의 장소 검색 기능. 탐색(NearbyExplore)의 검색과 같은 규칙만 옮겼다(화면 모양은 홈 디자인을 따른다).
//  - 오운디·공공 시설: 서버 api.places(kind=FACILITY, 검색 중심·반경·검색어/종목)
//  - 민간·공공 카카오 장소: 카카오 JS SDK 장소 검색(검색 결과는 화면 메모리에서만 사용, 오운디 예약 재고 아님)
//  - 모은 장소를 서버 홈 검색(POST /search/home)으로 보내 Jev 점수로 재정렬하고, 같은 요청에서 대화·턴·조건·실행·후보가 기록된다(usePlaceRanking)
// 카카오 장소 검색은 지도 SDK 인스턴스가 있어야 동작하므로, 홈에는 보이지 않는 작은 지도(engine)를 깔아 둔다.
import { useMemo, useRef, useState } from "react"
import { View } from "react-native"
import type { GeoPoint } from "@ownd/core/contract"
import { KakaoMap, type KakaoMapHandle } from "@ownd/ui"
import { api, newKey } from "../../lib/api"
import { useKakaoMapConfig } from "../../lib/maps"
import { getSession } from "../../lib/session"
import { useApi } from "../../lib/useApi"
import { baseEntries, fingerprint, mentionsPublic, mentionsSport, placeQueryFromText, toRankInput, type HomePlaceEntry, type PlaceQuerySpec } from "./homeJev"

export const PLACE_SEARCH_RADIUS_KM = 5
/** 공공 시설 검색 반경: 공공 시설은 수가 적고 구 단위로 흩어져 있어 검색 반경(5km)보다 넓게 찾는다(연수구 전체 포함) */
export const PUBLIC_SEARCH_RADIUS_KM = 15
/** Jev에 보내는 후보는 가까운 60곳까지로 제한해 요청 비용을 예측 가능하게 한다. */
const RANK_LIMIT = 60
const HOME_RECOMMENDATION_QUERIES = [
  "헬스장",
  "수영장",
  "풋살장",
  "테니스장",
  "배드민턴장",
  "클라이밍",
  "태권도장",
  "필라테스",
] as const

/** 검색 블록 = 엔터 1번의 입력. turnKey는 서버 턴과 1:1 */
export interface SearchBlock {
  turnKey: string
  text: string
}

/** 블록들을 순서대로 접어 장소 검색어·종목을 정한다(새 입력을 하나씩 더한 것과 같은 결과) */
const specOf = (blocks: SearchBlock[]): PlaceQuerySpec => blocks.reduce<PlaceQuerySpec | null>((prev, b) => placeQueryFromText(b.text, prev), null)!

export interface PlaceSearchRequest extends PlaceQuerySpec {
  center: GeoPoint
  radiusKm: number
  revision: number
  /** 결과 상자를 연 동안 유지 → 서버 검색 대화 1개(이전 입력이 Jev 문맥에 들어간다). 닫으면 새 대화 */
  searchKey: string
  /** 엔터 1번 = 서버 턴 1개. 검색 중심만 바꾸거나 블록을 지워 다시 정렬할 때는 마지막 블록의 키(새 턴 없이 새 실행) */
  turnKey: string
  /** 지금 보이는 검색 블록(입력 순서). 서버 Jev 문맥은 이 블록들만 */
  blocks: SearchBlock[]
}

export function usePlaceSearch(initialCenter: GeoPoint) {
  const cfg = useKakaoMapConfig()
  const map = useRef<KakaoMapHandle>(null)
  const [ready, setReady] = useState(false)
  const [mapError, setMapError] = useState<string | null>(null)
  const [request, setRequest] = useState<PlaceSearchRequest | null>(null)

  // 종목별 Kakao Places 키워드를 따로 조회해 추천 후보가 한 종류에 쏠리지 않게 한다.
  const recommendations = useApi(
    ready && !mapError ? async () => {
      const results = await Promise.allSettled(HOME_RECOMMENDATION_QUERIES.map((query) => map.current!.searchPlaces(query, initialCenter, PLACE_SEARCH_RADIUS_KM)))
      const successfulGroups = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : [])
      if (successfulGroups.length === 0) throw new Error("주변 운동 장소를 불러오지 못했어요.")
      const unique = new Map(successfulGroups.flat().map((place) => [place.id, place]))
      return [...unique.values()].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) || a.name.localeCompare(b.name, "ko"))
    } : null,
    ["home-recommendations", ready, mapError, initialCenter.lat, initialCenter.lng],
    { followSync: false },
  )

  // 장소 조회는 모으는 방법(중심·반경·검색어·종목)이 바뀔 때만 다시 한다. 같은 방법으로 블록만 더하거나 지우면 모은 장소를 그대로 두고 재정렬만 한다.
  // 옛 응답은 useApi가 버린다. 서버 실패와 카카오 실패는 따로 보여준다.
  const external = useApi(request && !request.publicOnly && ready && !mapError ? async () => {
    const groups = await Promise.all(request.kakaoQueries.map((query) => map.current!.searchPlaces(query, request.center, request.radiusKm)))
    const unique = new Map(groups.flat().map((p) => [p.id, p]))
    return [...unique.values()].sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity))
  } : null, ["home-kakao", ready, mapError, request && [request.center, request.radiusKm, request.kakaoQueries, request.publicOnly]], { followSync: false })
  // 공공 시설은 검색 반경보다 넓게(PUBLIC_SEARCH_RADIUS_KM) 찾고, 오운디 시설은 검색 반경 안만 남긴다
  const stored = useApi(
    request
      ? async () => {
          const res = await api.places({ kind: "FACILITY", lat: request.center.lat, lng: request.center.lng, radiusKm: Math.max(request.radiusKm, PUBLIC_SEARCH_RADIUS_KM), q: request.storedQuery || undefined, sport: request.sport ?? undefined, include: request.publicOnly ? "external" : undefined, limit: 200 })
          const items = res.items.filter((p) => p.kind !== "OWND_FACILITY" || (p.distanceKm !== null && p.distanceKm <= request.radiusKm))
          return { ...res, items, total: res.total - (res.items.length - items.length) }
        }
      : null,
    ["home-stored", request && [request.center, request.radiusKm, request.storedQuery, request.sport, request.publicOnly]],
    { followSync: false },
  )

  const kakaoUsable = cfg.state !== "unavailable" && !mapError
  const kakaoReason = mapError ?? cfg.reason ?? (cfg.state === "unavailable" ? "카카오 지도를 쓸 수 없는 환경이에요" : null)

  /** 새 입력 = 새 검색 블록. 결과 상자가 열려 있으면 같은 대화에 이어 붙인다 */
  const search = (text: string, center: GeoPoint, radiusKm = PLACE_SEARCH_RADIUS_KM) => {
    const searchKey = newKey()
    const turnKey = newKey()
    setRequest((r) => {
      const blocks = [...(r?.blocks ?? []), { turnKey, text }]
      return { ...specOf(blocks), center, radiusKm, searchKey: r?.searchKey ?? searchKey, turnKey, blocks, revision: (r?.revision ?? 0) + 1 }
    })
  }
  /**
   * 검색 블록 삭제: 남은 블록으로 다시 정렬한다(서버에는 삭제를 기록하지 않고, 남은 마지막 블록의 턴으로 새 실행만 만든다).
   * 마지막 블록은 여기서 지우지 않는다(화면이 결과 상자를 닫는다).
   * 장소 모으기: 남은 블록에 종목이 있으면 남은 블록 기준으로 다시 찾고, 없으면 지금 모은 장소를 그대로 둔다
   * (조건 문장만 남았을 때 그 문장을 장소 이름으로 찾아 결과가 비는 일을 막는다. 처음 입력 외에는 원래도 장소 이름 검색에 쓰지 않음).
   */
  const withdraw = (blockTurnKey: string) => {
    setRequest((r) => {
      if (!r) return r
      const blocks = r.blocks.filter((b) => b.turnKey !== blockTurnKey)
      if (!blocks.length || blocks.length === r.blocks.length) return r
      const spec = blocks.some((b) => mentionsSport(b.text)) ? specOf(blocks) : { ...r, text: blocks[blocks.length - 1].text }
      return { ...r, ...spec, publicOnly: blocks.some((b) => mentionsPublic(b.text)), turnKey: blocks[blocks.length - 1].turnKey, blocks, revision: r.revision + 1 }
    })
  }
  /** 열린 검색의 중심만 바꿔 다시 조회(지역·내 위치 변경) */
  const recenter = (center: GeoPoint) => setRequest((r) => (r ? { ...r, center, revision: r.revision + 1 } : r))
  const clear = () => setRequest(null)

  // 화면에 보이지 않는 검색용 지도. 배경 이미지 아래에 깔아 가려지게 둔다(투명도 0은 쓰지 않음).
  const engine =
    cfg.state === "ready" && cfg.apiKey && !mapError ? (
      <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: "absolute", left: 0, top: 0, width: 4, height: 4, overflow: "hidden" }}>
        <KakaoMap ref={map} apiKey={cfg.apiKey} origin={cfg.origin} center={initialCenter} autoFit={false} height={4} onReady={() => setReady(true)} onError={setMapError} />
      </View>
    ) : null

  return {
    request,
    search,
    withdraw,
    recenter,
    clear,
    engine,
    stored,
    external,
    kakaoUsable,
    kakaoReason,
    /** 홈 추천: 처음에는 현재 중심 5km 안의 운동 시설을 Kakao Places로 조회한다. */
    recommendationItems: recommendations.data ?? [],
    recommendationLoading: kakaoUsable && (!ready || recommendations.loading),
    recommendationError: !!recommendations.error,
    retryRecommendations: recommendations.reload,
    /** 카카오 장소를 아직 받는 중(지도 준비 전 포함) */
    kakaoLoading: !!request && !request.publicOnly && kakaoUsable && (!ready || external.loading),
    mapConfig: cfg.state === "ready" && cfg.apiKey ? { apiKey: cfg.apiKey, origin: cfg.origin } : null,
  }
}

export type PlaceSearch = ReturnType<typeof usePlaceSearch>

/**
 * 장소 전체(오운디·공공·카카오)를 서버 홈 검색으로 재정렬한다(Jev 점수 순). 같은 요청에서 검색 기록이 쌓인다.
 * 장소를 다 받은 뒤 한 번 요청하고, 응답 전·실패 시에는 기본 순서를 그대로 보여 준다(검색이 막히지 않게).
 * 후보가 0곳이어도 기록을 위해 요청하지만(서버는 Jev 재정렬을 부르지 않음) 화면은 기다리지 않는다.
 * order: 순서가 바뀔 때마다 달라지는 값(목록 재배치 움직임에 쓴다).
 * tracking·sourceOf: 재정렬이 적용된 동안만 실행·후보 ID(노출·상세·예약 이벤트 출처)
 */
export function usePlaceRanking(place: PlaceSearch) {
  const storedItems = place.stored.data?.items
  const kakaoItems = place.request?.publicOnly ? undefined : place.external.data
  const req = place.request
  const settled = !!req && !place.stored.loading && !place.kakaoLoading
  const base = useMemo(() => baseEntries(storedItems ?? [], kakaoItems ?? []), [storedItems, kakaoItems])
  const rankCandidates = useMemo(() => base.map(toRankInput).sort((a, b) => (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY)).slice(0, RANK_LIMIT), [base])
  const found = useMemo(() => ({ OWND: base.filter((e) => e.kind === "stored" && e.place.kind === "OWND_FACILITY").length, PUBLIC: base.filter((e) => e.kind === "stored" && e.place.kind !== "OWND_FACILITY").length, KAKAO: base.filter((e) => e.kind === "kakao").length }), [base])
  // 같은 후보 목록이면 같은 실행 키 → 다시 시도·재전송이 실행을 두 번 만들지 않는다
  const candidatesKey = useMemo(() => fingerprint(JSON.stringify([rankCandidates, found])), [rankCandidates, found])
  const ranking = useApi(
    settled && req
      ? () => {
          const sessionId = getSession()?.session.sessionId
          if (!sessionId) throw new Error("로그인이 필요해요.")
          return api.homeSearch({
            sessionId,
            searchKey: req.searchKey,
            turnKey: req.turnKey,
            executionKey: `${req.turnKey}:${req.revision}:${candidatesKey}`,
            text: req.blocks[req.blocks.length - 1].text,
            contextTurnKeys: req.blocks.map((b) => b.turnKey),
            searchCenter: req.center,
            radiusKm: req.radiusKm,
            retrieval: { kakaoQueries: req.publicOnly ? [] : req.kakaoQueries, storedQuery: req.storedQuery, sport: req.sport, found },
            places: rankCandidates,
          })
        }
      : null,
    ["home-search", req?.searchKey, req?.turnKey, req?.revision, candidatesKey, settled],
    { followSync: false },
  )
  const hasCandidates = rankCandidates.length > 0
  const applied = ranking.data && !ranking.loading && !ranking.error && hasCandidates ? ranking.data : null
  const entries = useMemo<HomePlaceEntry[]>(() => {
    if (!applied) return base
    const byKey = new Map(base.map((e) => [e.key, e]))
    const ordered = applied.items.map((i) => byKey.get(i.key)).filter((e): e is HomePlaceEntry => !!e)
    const seen = new Set(ordered.map((e) => e.key))
    return [...ordered, ...base.filter((e) => !seen.has(e.key))]
  }, [base, applied])
  const tracking = useMemo(() => {
    if (!applied) return null
    const byKey = new Map(applied.items.map((i) => [i.key, i.candidateId]))
    const facilityOf = new Map(base.flatMap((e) => (e.kind === "stored" && e.place.kind === "OWND_FACILITY" ? [[e.key, e.place.id] as const] : [])))
    return {
      executionId: applied.executionId,
      candidateOf: (key: string) => {
        const candidateId = byKey.get(key)
        return candidateId ? { candidateId, facilityId: facilityOf.get(key) ?? null, source: key.startsWith("kakao:") ? "KAKAO" : facilityOf.has(key) ? "OWND" : "PUBLIC" } : null
      },
    }
  }, [applied, base])
  const order = entries.map((e) => e.key).join("|")
  return {
    entries,
    order,
    ranking: ranking.loading && hasCandidates,
    error: hasCandidates ? ranking.error : null,
    retry: ranking.reload,
    tracking,
    /** 상세 화면으로 넘길 검색 출처(재정렬이 적용된 후보만) */
    sourceOf: (key: string) => {
      const c = tracking?.candidateOf(key)
      return c && tracking ? { executionId: tracking.executionId, candidateId: c.candidateId } : {}
    },
  }
}

export type HomeSearchTracking = NonNullable<ReturnType<typeof usePlaceRanking>["tracking"]>

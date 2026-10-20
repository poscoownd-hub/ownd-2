// 1회성 이벤트·노출(impression) 판정.
// facility_impression = FlatList onViewableItemsChanged + viewabilityConfig { itemVisiblePercentThreshold: 50, minimumViewTime: 500 }
// 로 "실제 화면 노출"이 확인된 후보만, execution×candidate당 1회 (v1 IntersectionObserver 대체, 규칙 동일).
// ScrollView 목록(홈 검색 결과)은 useScrollImpressions가 같은 규칙으로 판정한다.
import { useEffect, useRef, useState } from "react"
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ViewToken } from "react-native"
import { onHydrated, readJson, writeJson } from "@ownd/app"
import { track, type TrackFields } from "./queue"

const ONCE_KEY = "ownd.consumer.v2.eventsOnce"
const once = new Set<string>(readJson<string[]>(ONCE_KEY, []))
onHydrated(() => {
  for (const k of readJson<string[]>(ONCE_KEY, [])) once.add(k)
})
function markOnce(key: string): boolean {
  if (once.has(key)) return false
  once.add(key)
  writeJson(ONCE_KEY, [...once].slice(-2000))
  return true
}

/** 같은 키로는 1회만 보낸다. 예: search_results_viewed 1회/실행 */
export function trackOnce(key: string, type: Parameters<typeof track>[0], f: TrackFields) {
  if (markOnce(`${type}:${key}`)) track(type, f)
}

const IMPRESSION_VIEWABILITY = { itemVisiblePercentThreshold: 50, minimumViewTime: 500 } as const

interface ImpressionItem {
  executionId: string
  candidateId: string
  /** 오운디 시설이 아닌 장소 후보(공공·카카오, 홈 검색)는 null */
  facilityId: string | null
  spaceId?: string | null
  slotId?: string | null
  position: number
  /** 추가 속성(예: 홈 검색 surface·출처) */
  props?: Record<string, string | number | boolean | null>
}

/**
 * FlatList에 넘길 viewabilityConfig·onViewableItemsChanged 쌍.
 * getItem: 행 데이터 → 노출 대상 후보(검색 실행 후보가 아니면 null → 아무것도 보내지 않음).
 * FlatList는 이 쌍이 생성 후 바뀌면 안 되므로 처음 한 번만 만들고(useState), 최신 getItem·viewMode는 효과에서 ref로 넘긴다(렌더 중 ref 접근 없음).
 */
export function useImpressionTracker<T>(getItem: (item: T) => ImpressionItem | null, viewMode: "LIST" | "MAP" = "LIST") {
  const latest = useRef({ getItem, viewMode })
  useEffect(() => {
    latest.current = { getItem, viewMode }
  })
  const [pairs] = useState(() => [
    {
      viewabilityConfig: IMPRESSION_VIEWABILITY,
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: ViewToken<T>[]; changed: ViewToken<T>[] }) => {
        const { getItem: get, viewMode: mode } = latest.current
        for (const v of viewableItems) {
          if (!v.isViewable) continue
          const it = get(v.item)
          if (!it) continue
          trackOnce(`${it.executionId}:${it.candidateId}`, "facility_impression", {
            executionId: it.executionId,
            candidateId: it.candidateId,
            facilityId: it.facilityId,
            spaceId: it.spaceId ?? null,
            slotId: it.slotId ?? null,
            props: { ...it.props, position: it.position, viewMode: mode },
          })
        }
      },
    },
  ])
  return pairs
}

/**
 * ScrollView 목록용 노출 판정(위 FlatList용과 같은 규칙: 행 면적 50% 이상이 500ms 이상 보이면 execution×candidate당 1회).
 * 행 위치는 행의 onLayout, 보이는 범위는 ScrollView의 onLayout·onScroll로 받는다. 화면에는 아무것도 그리지 않는다.
 * getItem: (행 key, 그 위치를 잰 목록 순서 표시) → 노출 대상. 순서가 바뀐 뒤의 옛 위치로 판정하지 않도록, 지금 목록 순서와 다르면 null을 돌려준다.
 * 처리기는 처음 한 번만 만들고 최신 getItem은 효과에서 ref로 넘긴다.
 */
export function useScrollImpressions(getItem: (key: string, layoutTag: string) => ImpressionItem | null, viewMode: "LIST" | "MAP" = "LIST") {
  const latest = useRef({ getItem, viewMode })
  useEffect(() => {
    latest.current = { getItem, viewMode }
  })
  const [tracker] = useState(() => {
    const rows = new Map<string, { y: number; h: number; tag: string }>()
    const timers = new Map<string, ReturnType<typeof setTimeout>>()
    const view = { offset: 0, height: 0, listY: 0 }
    const visible = (key: string) => {
      const r = rows.get(key)
      if (!r || r.h <= 0 || view.height <= 0) return false
      const top = view.listY + r.y
      const shown = Math.min(top + r.h, view.offset + view.height) - Math.max(top, view.offset)
      return shown / r.h * 100 >= IMPRESSION_VIEWABILITY.itemVisiblePercentThreshold
    }
    const evaluate = () => {
      for (const key of rows.keys()) {
        const on = visible(key)
        const timer = timers.get(key)
        if (on && !timer) {
          timers.set(key, setTimeout(() => {
            timers.delete(key)
            const r = rows.get(key)
            if (!r || !visible(key)) return
            const { getItem: get, viewMode: mode } = latest.current
            const it = get(key, r.tag)
            if (!it) return
            trackOnce(`${it.executionId}:${it.candidateId}`, "facility_impression", {
              executionId: it.executionId,
              candidateId: it.candidateId,
              facilityId: it.facilityId,
              spaceId: it.spaceId ?? null,
              slotId: it.slotId ?? null,
              props: { ...it.props, position: it.position, viewMode: mode },
            })
          }, IMPRESSION_VIEWABILITY.minimumViewTime))
        } else if (!on && timer) {
          clearTimeout(timer)
          timers.delete(key)
        }
      }
    }
    return {
      /** ScrollView onLayout: 보이는 높이 */
      onViewportLayout: (e: LayoutChangeEvent) => {
        view.height = e.nativeEvent.layout.height
        evaluate()
      },
      /** ScrollView onScroll(scrollEventThrottle과 함께) */
      onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
        view.offset = e.nativeEvent.contentOffset.y
        view.height = e.nativeEvent.layoutMeasurement.height
        evaluate()
      },
      /**
       * ScrollView onContentSizeChange: 내용이 짧아지면 실제 스크롤 위치도 끝으로 당겨진다(스크롤 이벤트 없이).
       * 새 검색으로 목록이 잠깐 비었다가 다시 채워질 때 이전 위치를 그대로 믿지 않도록 같은 규칙으로 맞춘다.
       */
      onContentSizeChange: (_width: number, height: number) => {
        view.offset = Math.min(view.offset, Math.max(0, height - view.height))
        evaluate()
      },
      /** 행들을 감싼 View의 onLayout: 스크롤 내용 안에서의 시작 위치 */
      onListLayout: (e: LayoutChangeEvent) => {
        view.listY = e.nativeEvent.layout.y
        evaluate()
      },
      /** 행 onLayout(행을 감싼 View 기준 위치). tag = 이 위치를 잰 목록 순서 */
      onRowLayout: (key: string, tag: string) => (e: LayoutChangeEvent) => {
        rows.set(key, { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height, tag })
        evaluate()
      },
      dispose: () => {
        timers.forEach(clearTimeout)
        timers.clear()
      },
    }
  })
  useEffect(() => tracker.dispose, [tracker])
  return tracker
}

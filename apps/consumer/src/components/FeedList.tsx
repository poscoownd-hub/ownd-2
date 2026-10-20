// 후기(피드 아이템) 목록: 첫 페이지는 useApi(동기화 반영), 다음 페이지는 nextCursor로 이어 붙인다.
import { useEffect, useRef, useState, type ReactElement } from "react"
import { FlatList, RefreshControl } from "react-native"
import type { FeedItem, FeedRes } from "@ownd/core/contract"
import { Divider, EmptyState, ErrorState, LoadingState, PAGE_PADDING, space } from "@ownd/ui"
import { errorMessage, isUnreachable } from "../lib/api"
import { useSession } from "../lib/session"
import { useApi } from "../lib/useApi"
import { FeedItemView } from "./FeedItemView"

export function FeedList({
  load,
  deps,
  header,
  empty,
  hideFacility,
}: {
  load: (cursor: string | null) => Promise<FeedRes>
  deps: unknown[]
  header?: ReactElement
  empty: { title: string; description?: string }
  hideFacility?: boolean
}) {
  const session = useSession()
  const target = JSON.stringify([session?.user.userId, ...deps])
  const first = useApi(() => load(null), ["feed-list", ...deps])
  // 이어 붙인 페이지는 "어느 대상·어느 첫 페이지"에 이어진 것인지(base)와 함께 둔다. base가 바뀌면(계정·탭·첫 페이지 갱신) 렌더에서 바로 버린다
  const base = `${target}|${JSON.stringify(first.data?.items.map((it) => it.review.reviewId) ?? [])}`
  const [pages, setPages] = useState<{ base: string; items: FeedItem[]; cursor: string | null }>({ base: "", items: [], cursor: null })
  const [loadingFor, setLoadingFor] = useState<string | null>(null)
  const view = pages.base === base ? pages : { base, items: [] as FeedItem[], cursor: first.data?.nextCursor ?? null }
  const latestBase = useRef(base)
  useEffect(() => {
    latestBase.current = base
  })
  const inFlight = useRef<string | null>(null)
  const seen = new Set<string>()
  const items = [...(first.data?.items ?? []), ...view.items].filter((it) => {
    if (seen.has(it.review.reviewId)) return false
    seen.add(it.review.reviewId)
    return true
  })
  const loadMore = async () => {
    const myBase = base
    const cur = view
    if (!cur.cursor || inFlight.current === myBase) return
    inFlight.current = myBase
    setLoadingFor(myBase)
    try {
      const r = await load(cur.cursor)
      // 그 사이 대상이 바뀌었으면 버린다(늦은 응답)
      if (latestBase.current !== myBase) return
      setPages((p) => {
        const prev = p.base === myBase ? p : cur
        return { base: myBase, items: [...prev.items, ...r.items], cursor: r.nextCursor }
      })
    } catch {
      /* 다음 스크롤에서 다시 시도 */
    } finally {
      if (inFlight.current === myBase) inFlight.current = null
      setLoadingFor((x) => (x === myBase ? null : x))
    }
  }
  const loadingMore = loadingFor === base
  return (
    <FlatList
      data={items}
      keyExtractor={(it) => it.review.reviewId}
      renderItem={({ item }) => <FeedItemView item={item} hideFacility={hideFacility} />}
      ItemSeparatorComponent={() => <Divider />}
      ListHeaderComponent={
        <>
          {header}
          {first.loading ? <LoadingState /> : null}
          {first.error ? <ErrorState offline={isUnreachable(first.error)} message={errorMessage(first.error)} onRetry={first.reload} /> : null}
          {first.data && items.length === 0 ? <EmptyState title={empty.title} description={empty.description} /> : null}
        </>
      }
      ListFooterComponent={loadingMore ? <LoadingState /> : null}
      onEndReached={() => void loadMore()}
      onEndReachedThreshold={0.5}
      contentContainerStyle={{ paddingHorizontal: PAGE_PADDING, paddingBottom: space.xxxl * 2 }}
      refreshControl={<RefreshControl refreshing={first.refreshing} onRefresh={first.refresh} />}
    />
  )
}

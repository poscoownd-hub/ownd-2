// 조회 상태 블록: 로딩·오류·서버 연결 불가를 @ownd/ui 상태 블록으로만 보여준다.
import type { ReactNode } from "react"
import { ErrorState, LoadingState } from "@ownd/ui"
import { errorMessage, isUnreachable } from "../lib/api"
import type { Loaded } from "../lib/useApi"

export function QueryState<T>({ q, children, label }: { q: Loaded<T>; children: (data: T) => ReactNode; label?: string }) {
  if (q.data) return <>{children(q.data)}</>
  if (q.error) return <ErrorState message={errorMessage(q.error)} offline={isUnreachable(q.error)} onRetry={q.reload} />
  return <LoadingState label={label} />
}

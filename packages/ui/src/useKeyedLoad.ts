// 서버 조회 상태(두 앱 useApi 공용 핵심). 렌더 중에 ref를 읽거나 쓰지 않는다.
// - 결과는 그 결과를 만든 대상 키(key)와 함께 저장한다. 렌더는 key가 지금 대상과 같을 때만 data·error를 보여 준다
//   → 대상(시설·계정·날짜 등)을 바꾼 직후, 새 응답이 오기 전에 이전 대상의 데이터를 보여 주지 않는다.
// - 같은 대상의 재조회(동기화 tick·당겨서 새로고침·reload)는 기존 데이터를 유지한 채 조용히 바꾼다.
// - 늦게 도착한 이전 실행의 응답은 그 실행의 alive 플래그로 버린다(대상이 바뀌거나 재조회가 시작되면 이전 실행 정리).
import { useCallback, useEffect, useRef, useState } from "react"

export interface KeyedLoad<T> {
  data: T | null
  error: unknown
  loading: boolean
  refreshing: boolean
  reload: () => void
  refresh: () => void
  setData: (updater: (prev: T | null) => T | null) => void
}

interface Result<T> {
  key: string | null
  data: T | null
  error: unknown
  /** 같은 대상을 데이터 없이 다시 부르는 중(오류 뒤 '다시 시도') */
  retrying: boolean
}

/**
 * @param fn 조회 함수. null이면 조회하지 않는다(로그인 전·대상 없음)
 * @param key 조회 대상 식별(같으면 같은 대상). fn이 null이면 무시
 * @param refetch 같은 대상이라도 이 값이 바뀌면 조용히 다시 조회(동기화 tick 등)
 * @param onError 응답 오류 처리(예: 401이면 로그아웃). 화면 표시는 error로 한다
 */
export function useKeyedLoad<T>(fn: (() => Promise<T>) | null, key: string, refetch: unknown, onError?: (e: unknown) => void): KeyedLoad<T> {
  const [res, setRes] = useState<Result<T>>({ key: null, data: null, error: null, retrying: false })
  const [refreshing, setRefreshing] = useState(false)
  const [nonce, setNonce] = useState(0)
  // 최신 fn·onError는 효과 안에서만 읽는다(렌더 중 ref 접근 없음). 조회 효과보다 먼저 선언해 같은 커밋에서 먼저 갱신된다
  const fnRef = useRef(fn)
  const onErrorRef = useRef(onError)
  useEffect(() => {
    fnRef.current = fn
    onErrorRef.current = onError
  })
  const enabled = !!fn
  useEffect(() => {
    const f = fnRef.current
    if (!f) return
    let alive = true
    f().then(
      (d) => {
        if (!alive) return
        setRes({ key, data: d, error: null, retrying: false })
        setRefreshing(false)
      },
      (e: unknown) => {
        if (!alive) return
        onErrorRef.current?.(e)
        // 같은 대상의 재조회 실패면 기존 데이터는 남기고 오류를 함께 보여 준다
        setRes((p) => ({ key, data: p.key === key ? p.data : null, error: e, retrying: false }))
        setRefreshing(false)
      },
    )
    return () => {
      alive = false
    }
  }, [key, enabled, refetch, nonce])

  const reload = useCallback(() => {
    // 데이터가 없을 때(오류 화면에서 다시 시도)만 로딩으로 보인다. 데이터가 있으면 조용히 갱신
    setRes((p) => (p.data === null ? { ...p, error: null, retrying: true } : p))
    setNonce((n) => n + 1)
  }, [])
  const refresh = useCallback(() => {
    setRefreshing(true)
    setNonce((n) => n + 1)
  }, [])
  const setData = useCallback((u: (prev: T | null) => T | null) => setRes((p) => ({ ...p, data: u(p.data) })), [])

  const current = enabled && res.key === key
  return {
    data: current ? res.data : null,
    error: current ? res.error : null,
    loading: enabled && (!current || res.retrying),
    refreshing: current && refreshing,
    reload,
    refresh,
    setData,
  }
}

/** 현재 시각(ms)을 상태로 둔다 — 렌더 중 Date.now() 호출 없이 시간이 지남에 따라 다시 그린다 */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(t)
  }, [intervalMs])
  return now
}

/**
 * 시트·폼이 "열리는 순간"에만 true(그 렌더 한 번). 호출한 컴포넌트는 이때 렌더 중에 초안을 초기화한다(React의 상태 조정 방식).
 * 열려 있는 동안 원본 데이터가 동기화로 다시 와도 사용자가 고치던 초안을 덮지 않는다.
 */
export function useOpenEdge(open: boolean): boolean {
  const [prev, setPrev] = useState(open)
  if (prev !== open) {
    setPrev(open)
    return open
  }
  return false
}

/** 값(키)이 바뀐 렌더에서만 true — 대상이 바뀌면 초안을 버릴 때 쓴다 */
export function useChangeEdge(value: unknown): boolean {
  const [prev, setPrev] = useState(value)
  if (!Object.is(prev, value)) {
    setPrev(value)
    return true
  }
  return false
}

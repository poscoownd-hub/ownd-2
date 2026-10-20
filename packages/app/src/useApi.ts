// 서버 조회 훅: 로딩·오류·재조회(동기화 tick·당겨서 새로고침)를 한 곳에서 처리. 인증 만료(401)면 로그아웃해 로그인 화면으로.
import { useKeyedLoad } from "@ownd/ui"
import { isAuthError } from "./errors"

export interface Loaded<T> {
  data: T | null
  error: unknown
  loading: boolean
  /** 당겨서 새로고침 중(기존 데이터 유지) */
  refreshing: boolean
  reload: () => void
  refresh: () => void
  setData: (updater: (prev: T | null) => T | null) => void
}

export interface UseApiOptions {
  /** false면 동기화 tick에 따라 다시 조회하지 않는다 */
  followSync?: boolean
  /** 로그인 전에도 조회(로그인 화면처럼 인증이 필요 없는 조회) */
  public?: boolean
}

/**
 * deps가 바뀌거나 서버 저장소 변경(sync tick)이 감지되면 다시 조회한다. fn=null이면 조회하지 않는다.
 * requireSession이면 로그인 전(세션 없음)에는 public 조회만 한다.
 */
export function createUseApi(o: { useTick: () => number; useSessionKey: () => string | null; logout: () => Promise<void> | void; requireSession: boolean }) {
  const onLoadError = (e: unknown) => {
    if (isAuthError(e)) void o.logout()
  }
  return function useApi<T>(fn: (() => Promise<T>) | null, deps: unknown[], opts: UseApiOptions = {}): Loaded<T> {
    const tick = o.useTick()
    const who = o.useSessionKey()
    const run = o.requireSession && !who && !opts.public ? null : fn
    const depKey = JSON.stringify(deps) + ":" + (who ?? "public") + (run ? "" : ":off")
    return useKeyedLoad(run, depKey, opts.followSync === false ? 0 : tick, onLoadError)
  }
}

// /api/sync/version 3초 폴링(앱이 포그라운드일 때만). 값이 바뀌거나 연결이 복구되면 tick을 올려 현재 화면이 다시 조회하게 한다.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { AppState, type AppStateStatus } from "react-native"

export interface SyncState {
  /** 서버 저장소 변경(또는 연결 복구)을 감지할 때마다 1씩 증가 */
  tick: number
  /** 마지막 폴링에서 서버에 닿지 못함 */
  offline: boolean
  lastVersion: number | null
  lastCheckedAt: number | null
}

const INITIAL: SyncState = { tick: 0, offline: false, lastVersion: null, lastCheckedAt: null }
const POLL_MS = 3000

/** 앱 포그라운드 상태 */
export function useAppState(): AppStateStatus {
  const [state, setState] = useState<AppStateStatus>(AppState.currentState ?? "active")
  useEffect(() => {
    const sub = AppState.addEventListener("change", setState)
    return () => sub.remove()
  }, [])
  return state
}

export function createSync(fetchVersion: () => Promise<{ version: number }>) {
  const SyncContext = createContext<SyncState>(INITIAL)

  function SyncProvider({ children }: { children: ReactNode }) {
    const [state, setState] = useState<SyncState>(INITIAL)
    const last = useRef<number | null>(null)
    const appState = useAppState()
    useEffect(() => {
      if (appState !== "active") return
      let stopped = false
      const poll = async () => {
        try {
          const { version } = await fetchVersion()
          if (stopped) return
          const changed = last.current !== null && last.current !== version
          last.current = version
          setState((s) => ({ tick: changed || s.offline ? s.tick + 1 : s.tick, offline: false, lastVersion: version, lastCheckedAt: Date.now() }))
        } catch {
          if (!stopped) setState((s) => ({ ...s, offline: true, lastCheckedAt: Date.now() }))
        }
      }
      void poll()
      const id = setInterval(poll, POLL_MS)
      return () => {
        stopped = true
        clearInterval(id)
      }
    }, [appState])
    return <SyncContext.Provider value={state}>{children}</SyncContext.Provider>
  }

  return { SyncProvider, useSync: (): SyncState => useContext(SyncContext) }
}

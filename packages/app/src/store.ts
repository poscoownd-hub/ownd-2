// 저장소에 보관되는 작은 상태(로그인 세션 등): 동기 읽기 + 구독 훅. 네이티브는 디스크 불러오기가 끝나면 다시 읽는다.
import { useSyncExternalStore } from "react"
import { onHydrated, readJson, removeKey, writeJson } from "./storage"

export function createStoredValue<T>(key: string) {
  const listeners = new Set<() => void>()
  let current: T | null = readJson<T | null>(key, null)
  const emit = () => listeners.forEach((l) => l())
  onHydrated(() => {
    current ??= readJson<T | null>(key, null)
    emit()
  })
  const get = () => current
  const subscribe = (l: () => void) => {
    listeners.add(l)
    return () => void listeners.delete(l)
  }
  return {
    get,
    set(next: T | null) {
      current = next
      if (next) writeJson(key, next)
      else removeKey(key)
      emit()
    },
    use: (): T | null => useSyncExternalStore(subscribe, get, get),
  }
}

// 아주 작은 키-값 보관소(동기 API). 웹 미리보기는 localStorage.
// 네이티브(Android·iOS)는 메모리 + AsyncStorage 미러: 앱 시작 시 hydrateStorage()로 한 번 불러오고, 쓰기는 메모리에 즉시·디스크에 비동기.
// 로그인 세션(앱 사용자/사업자 ID·현재 시설)과 전송 대기 이벤트만 담는다 — 비밀번호·토큰은 담지 않는다(Firebase SDK가 따로 보관).
import { useSyncExternalStore } from "react"
import { Platform } from "react-native"
import AsyncStorage from "@react-native-async-storage/async-storage"

const PREFIX = "ownd."
const memory = new Map<string, string>()
const native = Platform.OS !== "web"
let hydrated = !native
const hydratedListeners = new Set<() => void>()

function webStorage(): Storage | null {
  if (native) return null
  try {
    return typeof localStorage !== "undefined" ? localStorage : null
  } catch {
    return null
  }
}

/** 네이티브: 저장된 "ownd." 키를 메모리로 불러온다(한 번). 실패해도 빈 상태로 시작한다 */
let hydrating: Promise<void> | null = null
export function hydrateStorage(): Promise<void> {
  if (hydrated) return Promise.resolve()
  hydrating ??= (async () => {
    try {
      const keys = (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith(PREFIX))
      for (const [k, v] of await AsyncStorage.multiGet(keys)) if (v !== null && !memory.has(k)) memory.set(k, v)
    } catch {
      /* 저장소를 읽지 못하면 로그인부터 다시 */
    } finally {
      hydrated = true
      hydratedListeners.forEach((l) => l())
    }
  })()
  return hydrating
}

/** 불러오기 완료 후 다시 읽어야 하는 모듈(세션·이벤트 큐)이 등록한다 */
export function onHydrated(cb: () => void): void {
  if (hydrated) return
  hydratedListeners.add(cb)
}

export function useStorageReady(): boolean {
  return useSyncExternalStore(
    (l) => {
      hydratedListeners.add(l)
      return () => void hydratedListeners.delete(l)
    },
    () => hydrated,
    () => hydrated,
  )
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = webStorage()?.getItem(key) ?? memory.get(key) ?? null
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export function writeJson(key: string, value: unknown) {
  const raw = JSON.stringify(value)
  memory.set(key, raw)
  try {
    webStorage()?.setItem(key, raw)
  } catch {
    /* 저장 불가 환경: 메모리로만 유지 */
  }
  if (native) AsyncStorage.setItem(key, raw).catch(() => undefined)
}

export function removeKey(key: string) {
  memory.delete(key)
  try {
    webStorage()?.removeItem(key)
  } catch {
    /* 무시 */
  }
  if (native) AsyncStorage.removeItem(key).catch(() => undefined)
}

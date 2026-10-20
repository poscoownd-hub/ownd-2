// 외부 공공 API 호출 공통: 시간 제한, 재시도(네트워크·시간 초과·429·5xx만), 호출 예산, 키 마스킹.
// fetch는 주입 가능(테스트는 가짜 fetch로 실제 네트워크를 쓰지 않는다).

import { maskSecrets } from "../../providers.ts"

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean
  status: number
  text(): Promise<string>
}>

export class ExternalHttpError extends Error {
  readonly status: number | null
  readonly retryable: boolean
  readonly code: "TIMEOUT" | "NETWORK" | "HTTP" | "BUDGET_EXCEEDED" | "BAD_RESPONSE" | "NOT_CONFIGURED"
  constructor(code: ExternalHttpError["code"], message: string, status: number | null = null, retryable = false) {
    super(message)
    this.code = code
    this.status = status
    this.retryable = retryable
  }
}

/** 실행 단위 호출 예산(공유누리 일일 허용량을 넘기지 않게 실행마다 상한을 둔다) */
export class CallBudget {
  used = 0
  readonly limit: number
  constructor(limit: number) {
    this.limit = limit
  }
  take() {
    if (this.used >= this.limit) throw new ExternalHttpError("BUDGET_EXCEEDED", `호출 예산 ${this.limit}회를 모두 썼어요`)
    this.used++
  }
}

export interface HttpOptions {
  fetchImpl?: FetchLike
  timeoutMs?: number
  retries?: number
  backoffMs?: number
  budget?: CallBudget
  /** 로그·오류에서 가릴 비밀값 */
  secrets?: Array<string | null | undefined>
  sleep?: (ms: number) => Promise<void>
  log?: (line: string) => void
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export async function requestText(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, o: HttpOptions = {}): Promise<string> {
  const f = o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  const timeoutMs = o.timeoutMs ?? 10_000
  const retries = o.retries ?? 2
  const backoff = o.backoffMs ?? 500
  const sleep = o.sleep ?? defaultSleep
  const masked = maskSecrets(url, o.secrets ?? [])
  let last: ExternalHttpError | null = null
  for (let attempt = 0; attempt <= retries; attempt++) {
    o.budget?.take()
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), timeoutMs)
    try {
      o.log?.(`[http] ${init.method ?? "GET"} ${masked} (시도 ${attempt + 1})`)
      const res = await f(url, { ...init, signal: ctl.signal })
      const text = await res.text()
      if (res.ok) return text
      const retryable = res.status === 429 || res.status >= 500
      last = new ExternalHttpError("HTTP", `외부 API 응답 ${res.status}: ${masked}`, res.status, retryable)
      if (!retryable) throw last
    } catch (e) {
      if (e instanceof ExternalHttpError) {
        if (!e.retryable) throw e
        last = e
      } else if ((e as { name?: string })?.name === "AbortError") {
        last = new ExternalHttpError("TIMEOUT", `외부 API 시간 초과(${timeoutMs}ms): ${masked}`, null, true)
      } else {
        last = new ExternalHttpError("NETWORK", `외부 API 연결 실패: ${masked} — ${maskSecrets(String((e as Error)?.message ?? e), o.secrets ?? [])}`, null, true)
      }
    } finally {
      clearTimeout(timer)
    }
    if (attempt < retries) await sleep(backoff * 2 ** attempt)
  }
  throw last ?? new ExternalHttpError("NETWORK", `외부 API 호출 실패: ${masked}`)
}

export async function requestJson(url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, o: HttpOptions = {}): Promise<unknown> {
  const text = await requestText(url, init, o)
  try {
    return JSON.parse(text)
  } catch {
    throw new ExternalHttpError("BAD_RESPONSE", `JSON이 아닌 응답: ${maskSecrets(url, o.secrets ?? [])} (앞부분 ${JSON.stringify(maskSecrets(text.slice(0, 80), o.secrets ?? []))})`)
  }
}

// 대화형 검색 상태. 자연어 발화와 구조화 조작(종목 칩·필터 시트·지역 시트·칩 ✕·확인·완화·지도 이동)을
// 모두 같은 턴 API(postTurn)로 보내 서버가 조건 레코드·버전·전이·실행을 만든다. 앱은 결과를 그대로 표시한다.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { ConditionState, ConversationRes, ExecutionRes, GeoPoint, StructuredOp, TurnReq, TurnRes } from "@ownd/core/contract"
import { api, errorCode, errorMessage, isAuthError, newKey } from "../lib/api"
import { regionCenter, useActivityRegion } from "../lib/region"
import { getSession, logout, useSession } from "../lib/session"
import { readJson, removeKey, writeJson } from "@ownd/app"

interface SearchError {
  code: string
  message: string
  retry: (() => void) | null
}

interface SubmitInput {
  text?: string
  ops?: StructuredOp[]
  searchCenter?: GeoPoint | null
}

interface SearchState {
  userId: string | null
  conversationId: string | null
  conditions: ConditionState[]
  lastTurn: TurnRes | null
  /** 화면에 표시 중인 실행(최신 또는 과거 재조회) */
  execution: ExecutionRes | null
  latestExecutionId: string | null
  /** 서버가 CONDITION_CONFLICT 오류로 실행을 막은 경우의 메시지 */
  conflictMessage: string | null
  history: ConversationRes | null
  busy: boolean
  restoring: boolean
  error: SearchError | null
  searchCenter: GeoPoint | null
  /** 마지막으로 보낸 발화(입력창 아래 "말한 내용" 표시용) */
  lastText: string | null
}

interface SearchApi extends SearchState {
  active: boolean
  viewingPast: boolean
  center: GeoPoint
  submit: (input: SubmitInput) => Promise<TurnRes | null>
  reset: () => void
  openExecution: (executionId: string) => Promise<void>
  backToLatest: () => Promise<void>
  loadHistory: () => Promise<void>
  clearError: () => void
}

const Ctx = createContext<SearchApi | null>(null)
const STORE = "ownd.consumer.v2.search"

const initial = (userId: string | null = null): SearchState => ({
  userId,
  conversationId: null,
  conditions: [],
  lastTurn: null,
  execution: null,
  latestExecutionId: null,
  conflictMessage: null,
  history: null,
  busy: false,
  restoring: false,
  error: null,
  searchCenter: null,
  lastText: null,
})

export function SearchProvider({ children }: { children: ReactNode }) {
  const session = useSession()
  const region = useActivityRegion()
  const [s, setS] = useState<SearchState>(() => initial(session?.user.userId ?? null))
  const generation = useRef(0)
  const submitting = useRef(false)
  const stateRef = useRef(s)
  stateRef.current = s
  const center = s.searchCenter ?? regionCenter(region)
  const centerRef = useRef(center)
  centerRef.current = center

  // 사용자 전환 시 초기화, 앱 재시작(웹 새로고침) 시 대화 복원(서버 저장 상태 재조회)
  // 효과 시작 때 generation을 올려 이전 사용자의 진행 중 전송(submit)을 무효화하고, 복원 응답은 이 실행의 alive로 거른다
  const userId = session?.user.userId ?? null
  useEffect(() => {
    const mine = ++generation.current
    submitting.current = false
    let alive = true
    // 복원 중에 사용자가 새 검색을 보내면(generation 증가) 복원 결과로 덮지 않는다
    const valid = () => alive && mine === generation.current
    const saved = userId ? readJson<{ userId: string; conversationId: string; executionId: string | null } | null>(STORE, null) : null
    if (!userId || !saved || saved.userId !== userId) {
      setS(initial(getSession()?.user.userId ?? null))
      return
    }
    const { conversationId, executionId } = saved
    setS({ ...initial(userId), restoring: true })
    ;(async () => {
      try {
        const conv = await api.getConversation(conversationId)
        if (!valid()) return
        const latest = conv.executions[conv.executions.length - 1]?.executionId ?? null
        const shown = executionId ?? latest
        const exe = shown ? await api.getExecution(shown) : null
        if (!valid()) return
        setS((p) => ({ ...p, conversationId, conditions: conv.conditions, history: conv, latestExecutionId: latest, execution: exe, restoring: false, searchCenter: exe?.execution.searchLocation ?? null }))
      } catch {
        if (!valid()) return
        removeKey(STORE)
        setS(initial(getSession()?.user.userId ?? null))
      }
    })()
    return () => {
      alive = false
    }
  }, [userId])

  // 표시 중인 대화/실행을 기억
  useEffect(() => {
    if (!session || !s.conversationId || s.userId !== session.user.userId || s.restoring) return
    writeJson(STORE, { userId: session.user.userId, conversationId: s.conversationId, executionId: s.execution?.execution.executionId ?? null })
  }, [session, s.userId, s.conversationId, s.execution, s.restoring])

  const run = useCallback(async (input: SubmitInput, key: string): Promise<TurnRes | null> => {
    const sess = getSession()
    if (!sess || submitting.current) return null
    submitting.current = true
    const mine = ++generation.current
    const valid = () => mine === generation.current && getSession()?.user.userId === sess.user.userId
    const text = input.text?.trim() || undefined
    setS((p) => ({ ...(p.userId === sess.user.userId ? p : initial(sess.user.userId)), busy: true, error: null, lastText: text ?? p.lastText }))
    const searchCenter = input.searchCenter ?? centerRef.current
    try {
      let conversationId = stateRef.current.userId === sess.user.userId ? stateRef.current.conversationId : null
      if (!conversationId) {
        const conv = await api.createConversation(sess.session.sessionId)
        if (!valid()) return null
        conversationId = conv.conversationId
        setS((p) => ({ ...p, conversationId, history: conv }))
      }
      const req: TurnReq = {
        sessionId: sess.session.sessionId,
        text,
        ops: input.ops && input.ops.length ? input.ops : undefined,
        searchCenter,
        execute: true,
        idempotencyKey: key,
      }
      const res = await api.postTurn(conversationId, req)
      if (!valid()) return null
      setS((p) => ({
        ...p,
        conversationId,
        conditions: res.conditions,
        lastTurn: res,
        execution: res.execution ?? (res.blockedReason ? null : p.execution),
        latestExecutionId: res.execution?.execution.executionId ?? p.latestExecutionId,
        conflictMessage: null,
        busy: false,
        searchCenter: input.searchCenter ?? p.searchCenter,
      }))
      return res
    } catch (e) {
      if (!valid()) return null
      if (isAuthError(e)) {
        void logout()
        return null
      }
      const code = errorCode(e)
      if (code === "CONDITION_CONFLICT") {
        // 서버가 오류로 실행을 막은 경우: 조건 현재 상태를 다시 받아 충돌 안내를 보인다
        const convId = stateRef.current.conversationId
        const conv = convId ? await api.getConversation(convId).catch(() => null) : null
        if (!valid()) return null
        setS((p) => ({ ...p, busy: false, conditions: conv?.conditions ?? p.conditions, execution: null, lastTurn: null, conflictMessage: errorMessage(e) }))
        return null
      }
      setS((p) => ({
        ...p,
        busy: false,
        error: {
          code,
          message: errorMessage(e),
          // 같은 멱등키로 재시도 → 서버가 같은 턴을 중복 생성하지 않는다
          retry: ["NETWORK", "INTERNAL", "AWS_AUTH_REQUIRED", "SERVICE_UNAVAILABLE", "REQUEST_OUTCOME_UNKNOWN"].includes(code) ? () => void run(input, key) : null,
        },
      }))
      return null
    } finally {
      if (mine === generation.current) submitting.current = false
    }
  }, [])

  const submit = useCallback((input: SubmitInput) => run(input, newKey()), [run])

  const reset = useCallback(() => {
    generation.current++
    submitting.current = false
    removeKey(STORE)
    setS(initial(getSession()?.user.userId ?? null))
  }, [])

  const openExecution = useCallback(async (executionId: string) => {
    submitting.current = false
    const mine = ++generation.current
    setS((p) => ({ ...p, busy: true, error: null }))
    try {
      const exe = await api.getExecution(executionId)
      if (mine !== generation.current) return
      setS((p) => ({ ...p, execution: exe, busy: false }))
    } catch (e) {
      if (mine !== generation.current) return
      setS((p) => ({ ...p, busy: false, error: { code: errorCode(e), message: errorMessage(e), retry: null } }))
    }
  }, [])

  const backToLatest = useCallback(async () => {
    const id = stateRef.current.latestExecutionId
    if (id) await openExecution(id)
  }, [openExecution])

  const loadHistory = useCallback(async () => {
    const id = stateRef.current.conversationId
    const mine = generation.current
    if (!id) return
    try {
      const conv = await api.getConversation(id)
      if (mine !== generation.current) return
      setS((p) => ({ ...p, history: conv }))
    } catch (e) {
      if (mine !== generation.current) return
      setS((p) => ({ ...p, error: { code: errorCode(e), message: errorMessage(e), retry: null } }))
    }
  }, [])

  const clearError = useCallback(() => setS((p) => ({ ...p, error: null })), [])

  const value = useMemo<SearchApi>(
    () => ({
      ...s,
      center,
      active: !!s.conversationId,
      viewingPast: !!s.execution && !!s.latestExecutionId && s.execution.execution.executionId !== s.latestExecutionId,
      submit,
      reset,
      openExecution,
      backToLatest,
      loadHistory,
      clearError,
    }),
    [s, center, submit, reset, openExecution, backToLatest, loadHistory, clearError],
  )
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSearch(): SearchApi {
  const v = useContext(Ctx)
  if (!v) throw new Error("SearchProvider 필요")
  return v
}

/** 현재 살아있는(ENDED 아님) 조건 */
export function liveConditions(conds: ConditionState[]): ConditionState[] {
  return conds.filter((c) => c.condition.currentStatus !== "ENDED" && c.version.status !== "ENDED")
}

export function findCondition(conds: ConditionState[], facet: string, value?: unknown): ConditionState | undefined {
  return liveConditions(conds).find((c) => c.condition.facet === facet && (value === undefined || JSON.stringify(c.version.payload.value) === JSON.stringify(value)))
}

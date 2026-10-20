// 대화형 검색: 턴 → 결정론 파서 → 판단기(제한된 분류) → 코드가 조건 전이 → 실행.
// 실행은 search_executions / execution_conditions(버전 고정) / supply_snapshots / Top20 search_candidates 로 저장하고,
// 과거 실행은 저장된 스냅샷으로만 재조회한다(현재 시설 정보로 결과를 재구성하지 않음).

import type { CandidateView, ConversationRes, ExecutionRes, StructuredOp, TurnReq, TurnRes } from "../contract/api.ts"
import type {
  ConditionFit,
  ConditionPayload,
  ConditionVersion,
  Facility,
  GeoPoint,
  QueryTurn,
  SearchExecution,
  Slot,
  Space,
  SupplySnapshot,
} from "../contract/entities.ts"
import type { Priority } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { DEFAULT_TIMEZONE, FACETS, REGIONS, TAXONOMY_VERSION, facetSpec } from "../contract/taxonomy.ts"
import type { Store, StoredCandidate, StoredExecutionCondition } from "../ports/repository.ts"
import type { JevClient } from "../ports/external.ts"
import { parseUtterance, PARSER_VERSION, type ParsedValue } from "../domain/parser.ts"
import {
  applyProposals,
  conditionLabel,
  findFilterConflicts,
  identityOf,
  validatePayload,
  type ConditionProposal,
  type ConditionStateLike,
} from "../domain/conditions.ts"
import {
  FIT_FUNCTION_VERSION,
  SCORE_ALGORITHM_VERSION,
  SORT_POLICY_NO_RANK,
  SORT_POLICY_SCORED,
  combineScore,
  compareCandidates,
  fitCheapness,
  fitDistance,
  fitTimeRange,
  haversineKm,
  normalizeWeights,
} from "../domain/ranking.ts"
import { localDayBoundsUtc, toLocalParts, timeToMinutes } from "../domain/time.ts"
import { medianInt } from "../domain/money.ts"
import { type Ctx, buildSlotViews, facilityAmountFor, findIdempotent, mustGet, nowIso, requestHash, requireString } from "./context.ts"
import { aspectSummary, facilitySummaries } from "./facilities.ts"
import { touchSession } from "./accounts.ts"
import { JudgeMeter } from "./judgeMeter.ts"

const TOP_N = 20
const DEFAULT_WINDOW_DAYS = 7
const JUDGE_CONFIDENCE_MIN = 0.6

const SEMANTIC_PAYLOAD: Record<string, ConditionPayload> = {
  cool: { op: "PREFER", label: "시원한 곳" },
  cleanliness: { op: "PREFER", label: "깨끗한 곳" },
  beginner_friendly: { op: "PREFER", label: "초보 친화" },
  cheapness: { op: "PREFER_LOW", unit: "KRW", label: "저렴한 곳" },
}

// ── 대화 ─────────────────────────────────────────────────
export async function createConversation(ctx: Ctx, userId: string, sessionId: string): Promise<ConversationRes> {
  requireString(sessionId, "sessionId")
  await touchSession(ctx, userId, sessionId)
  const at = nowIso(ctx)
  const conversationId = newId("conversation")
  await ctx.repo.tx((s) => s.insert("conversations", { conversationId, userId, status: "OPEN", createdAt: at, endedAt: null }))
  return getConversation(ctx, userId, conversationId)
}

export async function getConversation(ctx: Ctx, userId: string, conversationId: string): Promise<ConversationRes> {
  return ctx.repo.read(async (s) => {
    const conv = await mustGet(s.get("conversations", { conversationId }), "검색 대화", { conversationId })
    if (conv.userId !== userId) throw new OwndError("FORBIDDEN", "내 검색 대화만 볼 수 있어요.")
    const turns = await s.find("turns", { conversationId }, { orderBy: [["seq", "asc"]] })
    const executions = await s.find("executions", { conversationId }, { orderBy: [["executedAt", "asc"]] })
    return {
      conversationId,
      conditions: await loadConditionStates(s, conversationId),
      executions: executions.map((e) => ({ executionId: e.executionId, triggerTurnId: e.triggerTurnId, executedAt: e.executedAt, resultCount: e.resultCount })),
      turns: turns.map((t) => ({ turnId: t.turnId, seq: t.seq, maskedText: t.maskedText, interpretation: t.interpretation, createdAt: t.createdAt })),
    }
  })
}

export async function loadConditionStates(s: Store, conversationId: string): Promise<ConditionStateLike[]> {
  const conds = await s.find("conditions", { conversationId })
  if (!conds.length) return []
  const versions = new Map((await s.find("conditionVersions", { conditionVersionId: { in: conds.map((c) => c.currentVersionId) } })).map((v) => [v.conditionVersionId, v]))
  return conds
    .map((c) => ({ condition: c, version: versions.get(c.currentVersionId)! }))
    .sort((a, b) => a.version.createdAt.localeCompare(b.version.createdAt) || a.condition.conditionId.localeCompare(b.condition.conditionId))
}

// ── 턴 ───────────────────────────────────────────────────
export async function postTurn(ctx: Ctx, userId: string, conversationId: string, req: TurnReq): Promise<TurnRes> {
  requireString(req.idempotencyKey, "idempotencyKey", { max: 100 })
  requireString(req.sessionId, "sessionId")
  const text = typeof req.text === "string" ? req.text.slice(0, 500) : ""
  const ops = Array.isArray(req.ops) ? req.ops : []
  const searchCenter = validCenter(req.searchCenter)
  const execute = req.execute !== false
  const scope = `turn:${conversationId}`
  const hash = requestHash({ text, ops, searchCenter, execute })

  // 멱등: 같은 키면 저장된 응답 그대로
  const cached = await ctx.repo.read(async (s) => {
    const conv = await mustGet(s.get("conversations", { conversationId }), "검색 대화", { conversationId })
    if (conv.userId !== userId) throw new OwndError("FORBIDDEN", "내 검색 대화만 이어갈 수 있어요.")
    if (conv.status !== "OPEN") throw new OwndError("INVALID_STATE_TRANSITION", "종료된 검색 대화예요.")
    return findIdempotent(s, scope, req.idempotencyKey, hash)
  })
  if (cached) return cached.response as TurnRes
  await touchSession(ctx, userId, req.sessionId)

  const now = ctx.clock.now()
  const existing = await ctx.repo.read((s) => loadConditionStates(s, conversationId))
  // 1)~3) 파서·판단기·구조화 조작. 실제 제공자 실패는 숨기지 않는다(정상적인 무조건 검색으로 바꾸지 않음)
  const it = await interpretTurn(ctx.judge, { text, ops, existing, searchCenter, now }, "throw")
  // 4) 조건 전이 + 턴 저장 (한 트랜잭션)
  const rawRef = await storeRawText(ctx, conversationId, it)
  const applied = await ctx.repo.tx((s) => storeTurn(s, { conversationId, sessionId: req.sessionId, it, ops, at: now.toISOString(), rawRef }))

  // 5) 실행
  let execution: ExecutionRes | null = null
  let blockedReason: TurnRes["blockedReason"] = null
  const active = applied.conditions.filter((c) => c.version.status === "ACTIVE")
  const conflicts = findFilterConflicts(active.map((c) => c.version), (v) => applied.conditions.find((c) => c.version.conditionVersionId === v.conditionVersionId)!.condition.facet)
  if (applied.result.conflicts.length || conflicts.length) blockedReason = "CONDITION_CONFLICT"
  else if (execute) {
    execution = await runExecution(ctx, { conversationId, turnId: it.turnId, userId, sessionId: req.sessionId, searchCenter, states: active })
  }
  const res: TurnRes = {
    turn: applied.turn,
    transitions: applied.result.transitions,
    conditions: applied.conditions,
    confirmations: applied.result.confirmations,
    unparsed: it.unparsed,
    execution,
    blockedReason,
  }
  await ctx.repo.tx((s) => s.insert("idempotency", { scope, key: req.idempotencyKey, requestHash: hash, response: res, createdAt: nowIso(ctx) }))
  return res
}

/** 저장 전 턴 해석: 파서 값 + 판단기 분류 + 구조화 조작 → 조건 제안 */
export interface InterpretedTurn {
  turnId: string
  parsed: ReturnType<typeof parseUtterance> | null
  proposals: ConditionProposal[]
  unparsed: string[]
  judgeVersion: string
  classifyMeter: JudgeMeter
}

/**
 * 턴 해석(저장하지 않음). 대화형 검색(postTurn)과 홈 장소 검색(homeSearch)이 같은 규칙을 쓴다.
 * onJudgeFailure: "throw" = 실제 제공자 실패를 그대로 던진다(postTurn).
 *                 "pending" = 남은 조각을 해석 보류(unparsed)로 기록하고 계속한다(홈: 재정렬 결과는 그대로 보여 주고 조건만 보류).
 * 어느 쪽이든 분류 실패를 값으로 지어내지 않는다.
 */
export async function interpretTurn(
  judge: JevClient,
  input: { text: string; ops: StructuredOp[]; existing: ConditionStateLike[]; searchCenter: GeoPoint | null; now: Date },
  onJudgeFailure: "throw" | "pending",
): Promise<InterpretedTurn> {
  const { text, ops, existing, searchCenter, now } = input
  const openStates = existing.filter((x) => x.condition.currentStatus !== "ENDED")

  // 1) 결정론 파서
  const parsed = text.trim() ? parseUtterance(text, { now, timezone: DEFAULT_TIMEZONE, hasSearchCenter: !!searchCenter }) : null
  // 2) 판단기: 파서가 값을 뽑고 남은 조각만 (facet·필수/선호·priority·관계)
  const proposals: ConditionProposal[] = []
  const unparsed: string[] = []
  let judgeVersion = "none"
  const turnId = newId("turn")
  const classifyMeter = new JudgeMeter("CLASSIFY_UTTERANCE", turnId)
  if (parsed) {
    for (const v of parsed.values) proposals.push(proposalFromParsed(v, searchCenter))
    const fragments = parsed.fragments.map((f) => f.text).filter((t) => meaningful(t))
    if (fragments.length) {
      try {
        const out = await classifyMeter.time(fragments.length, () => judge.classifyUtterance({
          utterance: parsed.maskedText,
          fragments,
          activeConditions: openStates.map((x) => ({ conditionId: x.condition.conditionId, dimension: x.condition.dimension, facet: x.condition.facet, mode: x.version.mode, priority: x.version.priority })),
          allowedFacets: FACETS.map((f) => ({ dimension: f.dimension, facet: f.facet, allowedModes: f.allowedModes })),
        }), (o) => fragments.filter((f) => !o.intents.some((it) => it.fragment === f && it.facet)).length)
        judgeVersion = out.meta.judgeVersion
        const handled = new Set<string>()
        for (const it of out.intents) {
          if (!it.facet) continue
          handled.add(it.fragment)
          const spec = facetSpec(it.facet)
          if (!spec) continue
          if (it.relation.kind === "RETRACTS") {
            proposals.push({ ...baseProposal(it.facet), kind: "RETRACT", targetConditionId: it.relation.conditionId ?? undefined, judgeVersion: out.meta.judgeVersion, rationale: `판단기: "${it.fragment}" → ${spec.label} 철회` })
            continue
          }
          const mode = it.necessity === "REQUIRED" && spec.allowedModes.includes("FILTER") ? "FILTER" : spec.allowedModes.includes("RANK") ? "RANK" : "FILTER"
          const basePayload = SEMANTIC_PAYLOAD[it.facet] ?? { op: "PREFER" as const, label: spec.label }
          const payload: ConditionPayload = { ...basePayload, ...(spec.kind === "SEMANTIC" && it.direction === "LESS" ? { negated: true, label: `${spec.label} 제외` } : {}) }
          const low = it.confidence < JUDGE_CONFIDENCE_MIN
          proposals.push({
            ...baseProposal(it.facet),
            kind: "SET",
            identity: identityOf(it.facet, payload),
            mode,
            payload,
            priority: mode === "RANK" ? (it.priority ?? "LOW") : null,
            status: low ? "PENDING" : "ACTIVE",
            confidence: it.confidence,
            pendingReason: low ? `"${it.fragment}"을(를) '${payload.label}' 조건으로 반영할까요?` : null,
            options: low ? [{ label: `${payload.label} 우선`, payload }] : undefined,
            judgeVersion: out.meta.judgeVersion,
            rationale: `판단기(${out.meta.judgeVersion}): "${it.fragment}" → ${spec.label} ${mode === "FILTER" ? "필수" : `선호(${it.priority ?? "LOW"})`}`,
          })
        }
        for (const f of fragments) if (!handled.has(f)) unparsed.push(f)
      } catch (error) {
        // 실제 제공자 실패를 정상적인 무조건 검색으로 숨기지 않는다(홈은 보류로 기록하고 계속).
        if (onJudgeFailure === "throw" && error instanceof OwndError && ["SERVICE_UNAVAILABLE", "EXTERNAL_NOT_CONNECTED"].includes(error.code)) throw error
        // 분류 실패 → 해석 보류(값을 만들지 않음)
        unparsed.push(...fragments)
        judgeVersion = "unavailable"
      }
    }
  }
  // 3) 구조화 조작
  for (const op of ops) proposals.push(...proposalsFromOp(op, existing, searchCenter))
  return { turnId, parsed, proposals, unparsed, judgeVersion, classifyMeter }
}

/** 마스킹된 원문을 객체 저장소에 보존 기간과 함께 둔다(원문 없는 조작 턴은 null) */
export async function storeRawText(ctx: Ctx, conversationId: string, it: InterpretedTurn): Promise<{ key: string; expiresAt: string | null } | null> {
  if (!it.parsed) return null
  return ctx.storage.put({ key: `search-raw/${conversationId}/${it.turnId}.txt`, body: it.parsed.maskedText, contentType: "text/plain; charset=utf-8", retentionDays: ctx.config.searchRawRetentionDays })
}

/** 턴 저장 + 조건 전이(호출한 트랜잭션 안에서). 판단기 호출 계측도 같이 남긴다 */
export async function storeTurn(
  s: Store,
  input: { conversationId: string; sessionId: string; it: InterpretedTurn; ops: StructuredOp[]; at: string; rawRef: { key: string; expiresAt: string | null } | null },
): Promise<{ turn: QueryTurn; result: ReturnType<typeof applyProposals>; conditions: ConditionStateLike[] }> {
  const { conversationId, it, ops, at, rawRef } = input
  const { turnId, parsed, proposals, unparsed, judgeVersion, classifyMeter } = it
  const seq = (await s.count("turns", { conversationId })) + 1
  const turn: QueryTurn = {
    turnId,
    conversationId,
    seq,
    sessionId: input.sessionId,
    rawTextRef: rawRef?.key ?? null,
    rawExpiresAt: rawRef?.expiresAt ?? null,
    maskedText: parsed?.maskedText ?? (ops.length ? `[조작] ${ops.map((o) => o.op).join(", ")}` : "[같은 조건으로 다시 검색]"),
    interpretation: "INTERPRETED",
    parserVersion: PARSER_VERSION,
    createdAt: at,
  }
  await s.insert("turns", turn)
  const judgeLog = classifyMeter.row(at)
  if (judgeLog) await s.insert("judgeCalls", judgeLog)
  const current = await loadConditionStates(s, conversationId)
  const r = applyProposals(current, proposals, {
    conversationId,
    turnId,
    now: at,
    taxonomyVersion: TAXONOMY_VERSION,
    judgeVersion: judgeVersion === "none" ? `parser:${PARSER_VERSION}` : judgeVersion,
    newId: (k) => newId(k),
  })
  for (const c of r.conditionUpserts) await s.upsert("conditions", c)
  for (const v of r.newVersions) {
    // 파서/조작에서 온 버전은 판단기 버전 대신 파서 버전을 남긴다
    await s.insert("conditionVersions", v)
  }
  for (const t of r.transitions) await s.insert("transitions", t)
  const interpretation: QueryTurn["interpretation"] =
    parsed && !parsed.values.length && proposals.length === 0 ? "UNSUPPORTED" : r.confirmations.length ? "NEEDS_CONFIRMATION" : unparsed.length ? "PARTIAL" : "INTERPRETED"
  if (interpretation !== "INTERPRETED") await s.update("turns", { turnId }, { interpretation })
  return { turn: { ...turn, interpretation }, result: r, conditions: await loadConditionStates(s, conversationId) }
}

export function validCenter(c: unknown): GeoPoint | null {
  if (!c || typeof c !== "object") return null
  const { lat, lng } = c as GeoPoint
  if (typeof lat !== "number" || typeof lng !== "number" || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new OwndError("VALIDATION_FAILED", "검색 기준 위치가 올바르지 않아요.")
  return { lat, lng }
}

const FILLER = /^(?:꼭|반드시|필수|무조건|돼야|되어야|있어야|돼야지|됐으면|되면|좋겠어|좋겠다|좋아|가능하면|웬만하면|되도록|제일|가장|중요해|중요|상관없어|곳|데|장소|좀|더|너무|정말|진짜|그냥|있는|되는|하는|할|칠|치려|건데|는데|인데|하고|이고|요|해|해줘|해\s*줘|찾아|찾아줘|찾아\s*줘|알려줘|추천|추천해줘|원해|싶어|하고\s*싶어|있어|있나|있을까|어디|운동|예약|에서|으로|로|은|는|이|가|을|를|도|만|이랑|랑|와|과|에|의)$/
function meaningful(fragment: string): boolean {
  const tokens = fragment
    .split(/\s+/)
    .map((t) => t.replace(/[?!.~]+$/g, "").replace(/(?:은|는|이|가|을|를|도|만|에서|으로|로|에|요|이요)$/u, ""))
    .filter(Boolean)
  return tokens.some((t) => /[가-힣A-Za-z]{2,}/.test(t) && !FILLER.test(t) && !/^(?:곳으로|곳이|곳을|곳에|곳은|곳)$/.test(t))
}

function baseProposal(facet: string): ConditionProposal {
  const spec = facetSpec(facet)!
  return {
    kind: "SET",
    dimension: spec.dimension,
    facet,
    identity: facet,
    conditionKind: spec.kind,
    mode: spec.allowedModes[0],
    payload: { op: "PREFER" },
    priority: null,
    status: "ACTIVE",
    confidence: 1,
    pendingReason: null,
    judgeVersion: "user-op@1",
    rationale: "",
  }
}

function proposalFromParsed(v: ParsedValue, center: GeoPoint | null): ConditionProposal {
  const spec = facetSpec(v.facet)!
  if (v.modality === "RETRACT") {
    return { ...baseProposal(v.facet), kind: "RETRACT", identity: v.identity, payload: v.payload, judgeVersion: `parser:${PARSER_VERSION}`, rationale: `파서: "${v.matched}" + 철회 표현` }
  }
  let mode: "FILTER" | "RANK"
  if (v.modality === "REQUIRED") mode = spec.allowedModes.includes("FILTER") ? "FILTER" : "RANK"
  else if (v.modality === "PREFERRED") mode = spec.allowedModes.includes("RANK") ? "RANK" : "FILTER"
  else mode = spec.allowedModes.includes(v.defaultMode) ? v.defaultMode : spec.allowedModes[0]
  let payload = { ...v.payload }
  // 거리 FILTER/RANK의 기준 위치 고정
  if (v.facet === "distance_km" && center) payload = { ...payload, reference: { ...(payload.reference ?? {}), location: center } }
  // "가까운 곳"(PREFER_LOW)은 RANK만 의미가 있다
  if (v.facet === "distance_km" && payload.op === "PREFER_LOW") mode = "RANK"
  // "주차 가능하면" 같은 RANK에 쓰이는 HAS payload는 그대로 유지
  const priority: Priority | null = mode === "RANK" ? (v.emphasis || v.modality === "REQUIRED" ? "HIGH" : v.modality === "PREFERRED" ? "MEDIUM" : "LOW") : null
  return {
    kind: "SET",
    dimension: spec.dimension,
    facet: v.facet,
    identity: v.identity,
    conditionKind: spec.kind,
    mode,
    payload,
    priority,
    status: v.pendingReason ? "PENDING" : "ACTIVE",
    confidence: v.pendingReason ? 0.5 : 1,
    pendingReason: v.pendingReason,
    options: v.options,
    judgeVersion: `parser:${PARSER_VERSION}`,
    rationale: `파서(${PARSER_VERSION}): "${v.matched}" → ${spec.label} ${mode === "FILTER" ? "필수" : `선호(${priority})`}${v.modality !== "NONE" ? ` [표현: ${v.modality}]` : ""}`,
  }
}

function proposalsFromOp(op: StructuredOp, existing: ConditionStateLike[], center: GeoPoint | null): ConditionProposal[] {
  const find = (id: string) => {
    const x = existing.find((e) => e.condition.conditionId === id)
    if (!x) throw new OwndError("NOT_FOUND", "조건을 찾을 수 없어요.", { conditionId: id })
    return x
  }
  switch (op?.op) {
    case "SET": {
      const spec = facetSpec(op.facet)
      if (!spec || spec.dimension !== op.dimension) throw new OwndError("VALIDATION_FAILED", "등록되지 않은 조건이에요.", { facet: op.facet })
      let payload = op.payload
      if (op.facet === "distance_km" && center) payload = { ...payload, reference: { ...(payload.reference ?? {}), location: center } }
      validatePayload(op.facet, op.mode, payload)
      return [
        {
          ...baseProposal(op.facet),
          kind: "SET",
          identity: identityOf(op.facet, payload),
          mode: op.mode,
          payload,
          priority: op.mode === "RANK" ? (op.priority ?? "MEDIUM") : null,
          rationale: `구조화 조작: ${spec.label} ${op.mode === "FILTER" ? "필수" : "선호"} 설정`,
        },
      ]
    }
    case "REMOVE": {
      const x = find(op.conditionId)
      return [{ ...baseProposal(x.condition.facet), kind: "RETRACT", targetConditionId: x.condition.conditionId, rationale: "구조화 조작: 조건 삭제" }]
    }
    case "CONFIRM": {
      const x = find(op.conditionId)
      if (x.condition.currentStatus !== "PENDING") throw new OwndError("INVALID_STATE_TRANSITION", "확인 대기 중인 조건이 아니에요.")
      const payload = op.payload ?? x.version.payload
      validatePayload(x.condition.facet, x.version.mode, payload)
      return [
        {
          ...baseProposal(x.condition.facet),
          kind: "CONFIRM",
          targetConditionId: x.condition.conditionId,
          mode: x.version.mode,
          payload,
          priority: x.version.priority,
          rationale: "사용자 확인으로 적용",
        },
      ]
    }
    case "RELAX": {
      const x = find(op.conditionId)
      if (x.version.status !== "ACTIVE" || x.version.mode !== "FILTER") throw new OwndError("INVALID_STATE_TRANSITION", "완화할 수 있는 필수 조건이 아니에요.")
      const spec = facetSpec(x.condition.facet)!
      if (spec.allowedModes.includes("RANK")) {
        const payload: ConditionPayload = x.condition.facet === "distance_km" ? { ...x.version.payload, op: "PREFER_LOW" } : x.version.payload
        return [
          {
            ...baseProposal(x.condition.facet),
            kind: "SET",
            identity: identityOf(x.condition.facet, payload),
            mode: "RANK",
            payload,
            priority: "MEDIUM",
            rationale: "사용자가 선택한 완화: 필수 → 선호",
          },
        ]
      }
      return [{ ...baseProposal(x.condition.facet), kind: "RETRACT", targetConditionId: x.condition.conditionId, rationale: "사용자가 선택한 완화: 조건 해제" }]
    }
    default:
      throw new OwndError("VALIDATION_FAILED", "알 수 없는 조작이에요.")
  }
}

// ── 실행 ─────────────────────────────────────────────────
interface SlotCtx {
  slot: Slot & { currentPrice: { amount: number; currency: "KRW" } | null; priceId: string | null; remainingCapacity: number }
  space: Space
  facility: Facility
  startLocal: string
  localDate: string
}

function passes(x: SlotCtx, v: ConditionVersion, facet: string, center: GeoPoint | null): boolean {
  const p = v.payload
  switch (facet) {
    case "sport":
      return p.op === "IN" ? (p.value as string[]).includes(x.space.sport) : x.space.sport === p.value
    case "date":
      if (p.op === "BETWEEN") {
        const r = p.value as { from: string; to: string }
        return x.localDate >= r.from && x.localDate <= r.to
      }
      return x.localDate === p.value
    case "time_range": {
      const r = p.value as { from: string; to: string }
      const m = timeToMinutes(x.startLocal)
      return m >= timeToMinutes(r.from) && m < timeToMinutes(r.to)
    }
    case "party_size":
      // (D14) 정원 공유 슬롯은 남은 인원 기준(1회 대관 슬롯은 예약 가능하면 정원)
      return x.slot.remainingCapacity >= Number(p.value)
    case "region":
      return x.facility.regionCode === p.value
    case "distance_km": {
      const c = p.reference?.location ?? center
      if (!c || typeof p.value !== "number") return true
      return haversineKm(c, x.facility.location) <= p.value
    }
    case "parking":
      return x.facility.amenities.includes("PARKING")
    case "max_price":
      return !!x.slot.currentPrice && x.slot.currentPrice.amount <= Number(p.value)
    case "indoor":
      return x.space.indoor === p.value
    case "amenity":
      return x.facility.amenities.includes(p.value as never)
    case "ownership":
      return x.facility.ownership === p.value
    case "open_24h":
      return ["0", "1", "2", "3", "4", "5", "6"].every((day) => {
        const hours = x.facility.operatingHours[day as keyof typeof x.facility.operatingHours]
        return hours?.open === "00:00" && hours.close === "24:00"
      })
    case "instant_booking":
      return !x.facility.externalBookingUrl
    default:
      return true // 의미 조건은 FILTER로 쓰지 않는다
  }
}

async function runExecution(
  ctx: Ctx,
  input: { conversationId: string; turnId: string; userId: string; sessionId: string; searchCenter: GeoPoint | null; states: ConditionStateLike[] },
): Promise<ExecutionRes> {
  const now = ctx.clock.now()
  const at = now.toISOString()
  const tz = DEFAULT_TIMEZONE
  const facetOf = new Map(input.states.map((x) => [x.version.conditionVersionId, x.condition.facet]))
  const filters = input.states.filter((x) => x.version.mode === "FILTER").map((x) => x.version)
  const ranks = input.states.filter((x) => x.version.mode === "RANK").map((x) => x.version)
  const regionCond = input.states.find((x) => x.condition.facet === "region")
  const regionCode = regionCond ? String(regionCond.version.payload.value) : null
  const center = input.searchCenter ?? (regionCode && REGIONS[regionCode] ? REGIONS[regionCode].center : null)

  // 검색 창
  const dateCond = filters.find((v) => facetOf.get(v.conditionVersionId) === "date")
  let from = at
  let to = new Date(now.getTime() + DEFAULT_WINDOW_DAYS * 86400000).toISOString()
  if (dateCond) {
    const r = dateCond.payload.op === "BETWEEN" ? (dateCond.payload.value as { from: string; to: string }) : { from: String(dateCond.payload.value), to: String(dateCond.payload.value) }
    from = localDayBoundsUtc(r.from, tz).from
    to = localDayBoundsUtc(r.to, tz).to
    if (from < at) from = at
  }

  const data = await ctx.repo.read(async (s) => {
    const facilities = await s.find("facilities", { status: "ACTIVE" })
    const fMap = new Map(facilities.map((f) => [f.facilityId, f]))
    const spaces = new Map((await s.find("spaces", { facilityId: { in: facilities.map((f) => f.facilityId) } })).map((x) => [x.spaceId, x]))
    const slots = to > from ? await s.find("slots", { facilityId: { in: facilities.map((f) => f.facilityId) }, startsAt: { gt: from, lt: to }, status: "OPEN" }) : []
    const views = await buildSlotViews(s, slots, now, { spaces, facilities: fMap })
    const aspects = new Map<string, Awaited<ReturnType<typeof aspectSummary>>>()
    for (const f of facilities) aspects.set(f.facilityId, await aspectSummary(s, f.facilityId))
    return { facilities, fMap, spaces, views, aspects }
  })

  // (D14) 1인 가격 슬롯은 이 검색의 인원 기준 총액으로 비교·정렬·표시한다(인원 조건이 없으면 1인 기준)
  const partyCond = input.states.find((x) => x.condition.facet === "party_size")
  const party = partyCond && Number.isInteger(Number(partyCond.version.payload.value)) && Number(partyCond.version.payload.value) > 0 ? Number(partyCond.version.payload.value) : 1
  const available: SlotCtx[] = data.views
    .filter((v) => v.availability === "AVAILABLE")
    .map((v) => {
      const lp = toLocalParts(v.startsAt, data.fMap.get(v.facilityId)!.timezone)
      const slot = (v.pricingUnit === "PER_PERSON" && v.currentPrice ? { ...v, currentPrice: facilityAmountFor("PER_PERSON", v.currentPrice, party) } : v) as SlotCtx["slot"]
      return { slot, space: data.spaces.get(v.spaceId)!, facility: data.fMap.get(v.facilityId)!, startLocal: lp.time, localDate: lp.date }
    })
  const filterOk = (x: SlotCtx, list: ConditionVersion[]) => list.every((v) => passes(x, v, facetOf.get(v.conditionVersionId)!, center))
  const passing = available.filter((x) => filterOk(x, filters))
  const byFacility = new Map<string, SlotCtx[]>()
  for (const x of passing) {
    const arr = byFacility.get(x.facility.facilityId) ?? []
    arr.push(x)
    byFacility.set(x.facility.facilityId, arr)
  }
  // 0건이면 각 FILTER 하나만 풀었을 때 결과가 생기는지 확인 → 완화 후보(적용은 사용자 선택)
  const relaxable: string[] = []
  if (!byFacility.size) {
    for (const f of filters) {
      if (facetOf.get(f.conditionVersionId) === "date") continue
      const rest = filters.filter((x) => x !== f)
      if (available.some((x) => filterOk(x, rest))) relaxable.push(input.states.find((st) => st.version.conditionVersionId === f.conditionVersionId)!.condition.conditionId)
    }
  }

  // 후보 구성
  const timeRank = ranks.find((v) => facetOf.get(v.conditionVersionId) === "time_range")
  const cands = [...byFacility.entries()].map(([facilityId, slots]) => {
    const sorted = [...slots].sort((a, b) => {
      if (timeRank) {
        const r = timeRank.payload.value as { from: string; to: string }
        const fa = fitTimeRange(a.startLocal, r.from, r.to)
        const fb = fitTimeRange(b.startLocal, r.from, r.to)
        if (fa !== fb) return fb - fa
      }
      if (a.slot.startsAt !== b.slot.startsAt) return a.slot.startsAt < b.slot.startsAt ? -1 : 1
      return (a.slot.currentPrice?.amount ?? 0) - (b.slot.currentPrice?.amount ?? 0)
    })
    const rep = sorted[0]
    return {
      facilityId,
      rep,
      count: slots.length,
      distanceKm: center ? haversineKm(center, rep.facility.location) : null,
      price: rep.slot.currentPrice!.amount,
      earliestStart: [...slots].map((x) => x.slot.startsAt).sort()[0],
    }
  })
  const prices = cands.map((c) => c.price)
  const pMin = Math.min(...prices)
  const pMax = Math.max(...prices)
  const weights = normalizeWeights(ranks.map((v) => ({ id: v.conditionVersionId, priority: v.priority })))
  const executionId = newId("execution")
  const fitMeter = new JudgeMeter("SEMANTIC_FIT", executionId)

  const scored: Array<(typeof cands)[number] & { fits: ConditionFit[]; finalScore: number; appliedWeights: Record<string, number> }> = []
  for (const c of cands) {
    const fits: ConditionFit[] = []
    for (const v of ranks) {
      const facet = facetOf.get(v.conditionVersionId)!
      const p = v.payload
      const codeFit = (fit: number | null, ver: string): ConditionFit => ({ conditionVersionId: v.conditionVersionId, facet, fit, insufficientEvidence: fit === null, evidenceVersion: fit === null ? null : "db:current", judgeVersion: ver })
      switch (facet) {
        case "cheapness":
          fits.push(codeFit(fitCheapness(c.price, pMin, pMax), FIT_FUNCTION_VERSION.cheapness))
          break
        case "time_range": {
          const r = p.value as { from: string; to: string }
          fits.push(codeFit(fitTimeRange(c.rep.startLocal, r.from, r.to), FIT_FUNCTION_VERSION.time_range))
          break
        }
        case "distance_km":
          fits.push(codeFit(fitDistance(c.distanceKm), FIT_FUNCTION_VERSION.distance_km))
          break
        case "region":
          fits.push(codeFit(c.rep.facility.regionCode === p.value ? 1 : 0, FIT_FUNCTION_VERSION.region))
          break
        case "parking":
          fits.push(codeFit(c.rep.facility.amenities.includes("PARKING") ? 1 : 0, FIT_FUNCTION_VERSION.parking))
          break
        case "amenity":
          fits.push(codeFit(c.rep.facility.amenities.includes(p.value as never) ? 1 : 0, FIT_FUNCTION_VERSION.amenity))
          break
        case "indoor":
          fits.push(codeFit(c.rep.space.indoor === p.value ? 1 : 0, FIT_FUNCTION_VERSION.indoor))
          break
        case "sport":
          fits.push(codeFit((byFacility.get(c.facilityId) ?? []).some((x) => x.space.sport === p.value) ? 1 : 0, FIT_FUNCTION_VERSION.sport))
          break
        default: {
          // 의미 조건: 근거(설명·설비·공간 속성·검증된 리뷰 집계)를 판단기에 제공, 근거 없으면 제외
          const f = c.rep.facility
          const reviewAspects = (data.aspects.get(f.facilityId) ?? []).map((a) => ({ aspect: a.aspect as never, positive: a.positive, negative: a.negative, mixed: a.mixed, sample: a.sample }))
          const evidenceVersion = `facility@${f.updatedAt}|space@${c.rep.space.updatedAt}|reviews:${reviewAspects.reduce((s2, a) => s2 + a.sample, 0)}`
          try {
            const out = await fitMeter.time(1, () => ctx.judge.semanticFit({
              facet,
              direction: "MORE",
              evidence: { evidenceVersion, facilityDescription: f.description, amenities: f.amenities, spaceAttributes: { ...c.rep.space.attributes, indoor: c.rep.space.indoor }, reviewAspects },
            }), (o) => (o.insufficientEvidence || o.fit === null ? 1 : 0))
            fits.push({ conditionVersionId: v.conditionVersionId, facet, fit: out.fit === null || !v.payload.negated ? out.fit : 1 - out.fit, insufficientEvidence: out.insufficientEvidence || out.fit === null, evidenceVersion: out.fit === null ? null : evidenceVersion, judgeVersion: out.meta.judgeVersion })
          } catch {
            fits.push({ conditionVersionId: v.conditionVersionId, facet, fit: null, insufficientEvidence: true, evidenceVersion: null, judgeVersion: "unavailable" })
          }
        }
      }
    }
    const combined = combineScore(weights, fits.map((f) => ({ id: f.conditionVersionId, fit: f.fit })))
    scored.push({ ...c, fits, finalScore: combined.finalScore, appliedWeights: combined.appliedWeights })
  }
  const hasRank = ranks.length > 0
  scored.sort((a, b) =>
    compareCandidates(hasRank)(
      { finalScore: a.finalScore, availableSlotCount: a.count, earliestStart: a.earliestStart, distanceKm: a.distanceKm, price: a.price, facilityId: a.facilityId },
      { finalScore: b.finalScore, availableSlotCount: b.count, earliestStart: b.earliestStart, distanceKm: b.distanceKm, price: b.price, facilityId: b.facilityId },
    ),
  )
  const top = scored.slice(0, TOP_N)
  const passingPrices = passing.map((x) => x.slot.currentPrice!.amount)
  const execution: SearchExecution = {
    executionId,
    conversationId: input.conversationId,
    triggerTurnId: input.turnId,
    userId: input.userId,
    sessionId: input.sessionId,
    executedAt: at,
    searchLocation: center,
    searchRegionCode: regionCode,
    resultCount: byFacility.size,
    algorithmVersion: SCORE_ALGORITHM_VERSION,
    sortPolicyVersion: hasRank ? SORT_POLICY_SCORED : SORT_POLICY_NO_RANK,
    status: "EXECUTED",
    searchKind: "SLOT",
  }
  const supply: SupplySnapshot = {
    executionId,
    searchArea: { regionCode, center, radiusKm: (() => {
      const d = filters.find((v) => facetOf.get(v.conditionVersionId) === "distance_km")
      return d && typeof d.payload.value === "number" ? d.payload.value : null
    })() },
    searchWindow: { from, to },
    facilitiesBeforeFilter: data.facilities.length,
    facilitiesAfterFilter: byFacility.size,
    availableSlotsAfterFilter: passing.length,
    priceMin: passingPrices.length ? { amount: Math.min(...passingPrices), currency: "KRW" } : null,
    priceMax: passingPrices.length ? { amount: Math.max(...passingPrices), currency: "KRW" } : null,
    priceMedian: passingPrices.length ? { amount: medianInt(passingPrices)!, currency: "KRW" } : null,
    appliedFilters: filters.map((v) => v.conditionVersionId),
    relaxableConditionIds: relaxable,
    snapshotAt: at,
  }
  const execConds: StoredExecutionCondition[] = input.states.map((x) => ({
    executionId,
    conditionVersionId: x.version.conditionVersionId,
    normalizedWeight: x.version.mode === "RANK" ? Math.round((weights[x.version.conditionVersionId] ?? 0) * 1e6) / 1e6 : null,
    facet: x.condition.facet,
    mode: x.version.mode,
    label: conditionLabel(x.condition.facet, x.version.payload, x.version.mode, x.version.priority),
  }))
  const candidates: StoredCandidate[] = top.map((c, i) => ({
    candidateId: newId("candidate"),
    executionId,
    facilityId: c.facilityId,
    spaceId: c.rep.space.spaceId,
    slotId: c.rep.slot.slotId,
    displayPrice: c.rep.slot.currentPrice!,
    distanceKm: c.distanceKm,
    fits: c.fits,
    appliedWeights: c.appliedWeights,
    finalScore: c.finalScore,
    rank: i + 1,
    exposable: true,
    availableSlotCount: c.count,
    repSlotStartsAt: c.rep.slot.startsAt,
    repSlotEndsAt: c.rep.slot.endsAt,
    repSpaceName: c.rep.space.name,
    createdAt: at,
  }))
  await ctx.repo.tx(async (s) => {
    await s.insert("executions", execution)
    for (const ec of execConds) await s.insert("executionConditions", ec)
    await s.insert("supplySnapshots", supply)
    for (const c of candidates) await s.insert("candidates", c)
    const judgeLog = fitMeter.row(at)
    if (judgeLog) await s.insert("judgeCalls", judgeLog)
  })
  return getExecution(ctx, input.userId, executionId)
}

/** 과거 실행 재조회: 저장된 실행·조건 버전·공급 스냅샷·후보 점수 그대로 */
export async function getExecution(ctx: Ctx, userId: string, executionId: string): Promise<ExecutionRes> {
  const now = ctx.clock.now()
  return ctx.repo.read(async (s) => {
    const execution = await mustGet(s.get("executions", { executionId }), "검색 실행", { executionId })
    if (execution.userId !== userId) throw new OwndError("FORBIDDEN", "내 검색 결과만 볼 수 있어요.")
    // 홈 장소 검색 실행은 슬롯 후보·슬롯 공급 요약이 없다(장소 후보는 search_place_candidates)
    if (execution.searchKind !== "SLOT") throw new OwndError("NOT_FOUND", "예약 검색 실행이 아니에요.", { executionId })
    const ecs = await s.find("executionConditions", { executionId })
    const supply = (await s.get("supplySnapshots", { executionId }))!
    const cands = await s.find("candidates", { executionId }, { orderBy: [["rank", "asc"]] })
    const facilities = await s.find("facilities", { facilityId: { in: cands.map((c) => c.facilityId) } })
    const summaries = new Map((await facilitySummaries(ctx, s, facilities, now)).map((f) => [f.facilityId, f]))
    const candidates: CandidateView[] = cands.map((c) => {
      const { repSlotStartsAt, repSlotEndsAt, repSpaceName, createdAt: _c, ...rest } = c
      return {
        ...rest,
        facility: summaries.get(c.facilityId)!,
        representativeSlot: { slotId: c.slotId, startsAt: repSlotStartsAt, endsAt: repSlotEndsAt, spaceName: repSpaceName },
        fitsDetail: c.fits,
      }
    })
    return {
      execution,
      executionConditions: ecs.map((e) => ({ conditionVersionId: e.conditionVersionId, normalizedWeight: e.normalizedWeight, facet: e.facet, mode: e.mode, label: e.label })),
      supply,
      candidates,
    }
  })
}

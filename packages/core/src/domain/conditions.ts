// 조건 상태 머신 (아키텍처 5절).
// ADD = 새 condition_id + v1, UPDATE = 같은 condition_id의 새 버전, REMOVE = 종료(ENDED) 버전, NO_CHANGE = 기존 유지.
// 미언급은 종료 사유가 아니다 → 이번 턴에 언급되지 않은 열린 조건은 모두 NO_CHANGE로 기록하고 그대로 둔다.
// PENDING은 검색(필터·순위)에 적용하지 않는다.

import type {
  ConditionPayload,
  ConditionTransition,
  ConditionVersion,
  SearchCondition,
} from "../contract/entities.ts"
import type { ConditionAction, ConditionDimension, ConditionKind, ConditionMode, Priority } from "../contract/enums.ts"
import { OwndError } from "../contract/errors.ts"
import { AMENITY_KEYS } from "../contract/entities.ts"
import { FACETS, REGIONS, SPORTS, facetSpec } from "../contract/taxonomy.ts"
import { isLocalDate, isLocalTime } from "./time.ts"

export interface ConditionStateLike {
  condition: SearchCondition
  version: ConditionVersion
}

export type ProposalKind = "SET" | "RETRACT" | "CONFIRM" | "BUMP_PRIORITY"

export interface ConditionProposal {
  kind: ProposalKind
  dimension: ConditionDimension
  facet: string
  identity: string
  conditionKind: ConditionKind
  mode: ConditionMode
  payload: ConditionPayload
  priority: Priority | null
  status: "ACTIVE" | "PENDING"
  confidence: number
  pendingReason: string | null
  rationale: string
  /** 이 버전을 만든 판단 주체(파서·판단기·사용자 조작) 버전 */
  judgeVersion?: string
  /** CONFIRM/RELAX/REMOVE처럼 특정 조건을 지목한 경우 */
  targetConditionId?: string
  options?: Array<{ label: string; payload: ConditionPayload }>
}

export interface ApplyContext {
  conversationId: string
  turnId: string
  now: string
  taxonomyVersion: string
  judgeVersion: string
  newId: (kind: "condition" | "conditionVersion" | "transition") => string
}

export interface ApplyResult {
  transitions: ConditionTransition[]
  newVersions: ConditionVersion[]
  /** 새로 만들거나 상태가 바뀐 조건 레코드 */
  conditionUpserts: SearchCondition[]
  /** 같은 턴의 서로 다른 값 → 확인 필요 */
  conflicts: Array<{ identity: string; conditionId: string; options: Array<{ label: string; payload: ConditionPayload }> }>
  /** PENDING 조건의 확인 질문 */
  confirmations: Array<{ conditionId: string; question: string; options?: Array<{ label: string; payload: ConditionPayload }> }>
}

export const PRIORITY_ORDER: Priority[] = ["LOW", "MEDIUM", "HIGH"]
export function bumpPriority(p: Priority | null): Priority {
  if (!p) return "MEDIUM"
  return PRIORITY_ORDER[Math.min(PRIORITY_ORDER.length - 1, PRIORITY_ORDER.indexOf(p) + 1)]
}

/** 같은 요구인지 판단하는 키. 설비는 설비 종류별로 별개 요구 */
export function identityOf(facet: string, payload: ConditionPayload): string {
  if (facet === "amenity") return `amenity:${String(payload.value)}`
  return facet
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

function versionDiffers(v: ConditionVersion, p: ConditionProposal): boolean {
  return (
    v.mode !== p.mode ||
    v.status !== p.status ||
    (v.priority ?? null) !== (p.mode === "RANK" ? p.priority : null) ||
    !sameValue({ ...v.payload, label: undefined }, { ...p.payload, label: undefined })
  )
}

export function applyProposals(existing: ConditionStateLike[], proposals: ConditionProposal[], ctx: ApplyContext): ApplyResult {
  const out: ApplyResult = { transitions: [], newVersions: [], conditionUpserts: [], conflicts: [], confirmations: [] }
  const open = new Map<string, ConditionStateLike>()
  for (const s of existing) {
    if (s.condition.currentStatus !== "ENDED") open.set(identityOf(s.condition.facet, s.version.payload), s)
  }
  const byId = new Map(existing.map((s) => [s.condition.conditionId, s]))
  const touched = new Set<string>()

  // 같은 턴의 같은 identity 그룹화 → 충돌 판정
  const groups = new Map<string, ConditionProposal[]>()
  for (const p of proposals) {
    let key = p.identity
    if (p.targetConditionId) {
      const t = byId.get(p.targetConditionId)
      if (!t) throw new OwndError("NOT_FOUND", "조건을 찾을 수 없어요.", { conditionId: p.targetConditionId })
      key = identityOf(t.condition.facet, t.version.payload)
    }
    const arr = groups.get(key) ?? []
    arr.push(p)
    groups.set(key, arr)
  }

  for (const [identity, group] of groups) {
    const sets = group.filter((p) => p.kind === "SET")
    const distinctValues = new Map<string, ConditionProposal>()
    for (const s of sets) distinctValues.set(JSON.stringify(s.payload.value ?? null), s)
    let p: ConditionProposal = group[group.length - 1]
    let conflictOptions: Array<{ label: string; payload: ConditionPayload }> | null = null
    if (distinctValues.size > 1 && sets.every((s) => s.mode === "FILTER")) {
      conflictOptions = [...distinctValues.values()].map((s) => ({ label: s.payload.label ?? String(s.payload.value), payload: s.payload }))
      p = { ...sets[sets.length - 1], status: "PENDING", pendingReason: "같은 말 안에 서로 다른 값이 있어요. 어느 쪽으로 찾을까요?" }
    }
    const current = p.targetConditionId ? byId.get(p.targetConditionId) : open.get(identity)

    const writeVersion = (cond: SearchCondition, prev: ConditionVersion | null, action: ConditionAction, np: Partial<ConditionVersion>, rationale: string) => {
      const version: ConditionVersion = {
        conditionVersionId: ctx.newId("conditionVersion"),
        conditionId: cond.conditionId,
        version: (prev?.version ?? 0) + 1,
        kind: np.kind ?? prev!.kind,
        mode: np.mode ?? prev!.mode,
        payload: np.payload ?? prev!.payload,
        priority: (np.mode ?? prev!.mode) === "RANK" ? (np.priority !== undefined ? np.priority : prev!.priority) ?? "LOW" : null,
        status: np.status ?? prev!.status,
        sourceTurnId: ctx.turnId,
        confidence: np.confidence ?? prev?.confidence ?? 1,
        pendingReason: np.status === "PENDING" ? np.pendingReason ?? "확인이 필요해요." : null,
        taxonomyVersion: ctx.taxonomyVersion,
        judgeVersion: p.judgeVersion ?? np.judgeVersion ?? ctx.judgeVersion,
        createdAt: ctx.now,
      }
      const updated: SearchCondition = {
        ...cond,
        currentStatus: version.status,
        currentVersionId: version.conditionVersionId,
        endedTurnId: version.status === "ENDED" ? ctx.turnId : null,
      }
      out.newVersions.push(version)
      out.conditionUpserts.push(updated)
      out.transitions.push({
        transitionId: ctx.newId("transition"),
        turnId: ctx.turnId,
        conditionId: cond.conditionId,
        action,
        fromVersionId: prev?.conditionVersionId ?? null,
        toVersionId: version.conditionVersionId,
        rationale,
        createdAt: ctx.now,
      })
      if (version.status === "PENDING") {
        out.confirmations.push({ conditionId: cond.conditionId, question: version.pendingReason!, options: conflictOptions ?? p.options })
      }
      if (conflictOptions) out.conflicts.push({ identity, conditionId: cond.conditionId, options: conflictOptions })
      touched.add(cond.conditionId)
      return version
    }

    if (p.kind === "RETRACT") {
      if (!current || current.condition.currentStatus === "ENDED") continue // 철회할 조건이 없음 → 변화 없음
      writeVersion(current.condition, current.version, "REMOVE", { status: "ENDED" }, p.rationale)
      continue
    }
    if (p.kind === "CONFIRM") {
      if (!current) continue
      writeVersion(current.condition, current.version, "UPDATE", { status: "ACTIVE", payload: p.payload, mode: p.mode, priority: p.priority, confidence: 1 }, p.rationale)
      continue
    }
    if (p.kind === "BUMP_PRIORITY") {
      if (current && current.condition.currentStatus !== "ENDED" && current.version.mode === "RANK") {
        const next = bumpPriority(current.version.priority)
        const target = p.priority && PRIORITY_ORDER.indexOf(p.priority) > PRIORITY_ORDER.indexOf(next) ? p.priority : next
        if (target === current.version.priority && current.version.status === "ACTIVE") {
          out.transitions.push(noChange(current, ctx, `${p.rationale} (이미 최고 우선순위)`))
          touched.add(current.condition.conditionId)
        } else {
          writeVersion(current.condition, current.version, "UPDATE", { priority: target, status: "ACTIVE" }, p.rationale)
        }
        continue
      }
      // 기존 조건이 없으면 새 요구로 추가
      p = { ...p, kind: "SET", priority: p.priority ?? "MEDIUM" }
    }

    // SET
    if (current && current.condition.currentStatus !== "ENDED") {
      if (!versionDiffers(current.version, p)) {
        out.transitions.push(noChange(current, ctx, `${p.rationale} (값·강도 동일)`))
        touched.add(current.condition.conditionId)
        continue
      }
      writeVersion(
        current.condition,
        current.version,
        "UPDATE",
        { kind: p.conditionKind, mode: p.mode, payload: p.payload, priority: p.priority, status: p.status, pendingReason: p.pendingReason, confidence: p.confidence },
        p.rationale,
      )
    } else {
      const cond: SearchCondition = {
        conditionId: ctx.newId("condition"),
        conversationId: ctx.conversationId,
        dimension: p.dimension,
        facet: p.facet,
        currentStatus: p.status,
        currentVersionId: "",
        createdTurnId: ctx.turnId,
        endedTurnId: null,
      }
      writeVersion(
        cond,
        null,
        "ADD",
        { kind: p.conditionKind, mode: p.mode, payload: p.payload, priority: p.priority, status: p.status, pendingReason: p.pendingReason, confidence: p.confidence },
        p.rationale,
      )
    }
  }

  // 미언급 조건은 유지(NO_CHANGE)
  for (const s of open.values()) {
    if (!touched.has(s.condition.conditionId)) out.transitions.push(noChange(s, ctx, "이번 발화에서 언급되지 않아 유지"))
  }
  return out
}

function noChange(s: ConditionStateLike, ctx: ApplyContext, rationale: string): ConditionTransition {
  return {
    transitionId: ctx.newId("transition"),
    turnId: ctx.turnId,
    conditionId: s.condition.conditionId,
    action: "NO_CHANGE",
    fromVersionId: s.version.conditionVersionId,
    toVersionId: s.version.conditionVersionId,
    rationale,
    createdAt: ctx.now,
  }
}

/** 명백히 모순되는 ACTIVE FILTER 목록 (있으면 검색 미실행) */
export function findFilterConflicts(active: ConditionVersion[], facetOf: (v: ConditionVersion) => string): string[] {
  const out: string[] = []
  for (const v of active) {
    if (v.mode !== "FILTER" || v.status !== "ACTIVE") continue
    const f = facetOf(v)
    const val = v.payload.value as { from?: string; to?: string } | number | undefined
    if ((f === "time_range" || f === "date") && val && typeof val === "object" && val.from && val.to && val.from >= val.to && f === "time_range")
      out.push(`${v.conditionVersionId}: 시간 범위의 시작이 끝보다 늦어요`)
    if (f === "date" && v.payload.op === "BETWEEN" && val && typeof val === "object" && val.from! > val.to!) out.push(`${v.conditionVersionId}: 날짜 범위가 올바르지 않아요`)
    if (f === "max_price" && typeof val === "number" && val <= 0) out.push(`${v.conditionVersionId}: 최대 금액이 0원 이하예요`)
    if (f === "party_size" && typeof val === "number" && val <= 0) out.push(`${v.conditionVersionId}: 인원이 올바르지 않아요`)
  }
  return out
}

/** 구조화 조작(SET)의 payload 검증. facet 레지스트리 밖이거나 형식이 틀리면 VALIDATION_FAILED */
export function validatePayload(facet: string, mode: ConditionMode, payload: ConditionPayload): void {
  const spec = facetSpec(facet)
  const bad = (msg: string): never => {
    throw new OwndError("VALIDATION_FAILED", `조건 값이 올바르지 않아요: ${msg}`, { facet })
  }
  if (!spec) bad(`등록되지 않은 조건(${facet})`)
  if (!spec!.allowedModes.includes(mode)) bad(`${spec!.label}은(는) ${mode === "FILTER" ? "필수" : "선호"} 조건으로 쓸 수 없어요`)
  const v = payload?.value
  switch (facet) {
    case "sport":
      if (payload.op === "EQ" ? !(typeof v === "string" && SPORTS[v]) : !(Array.isArray(v) && v.every((x) => SPORTS[x]))) bad("종목")
      break
    case "date":
      if (payload.op === "EQ") {
        if (!isLocalDate(v)) bad("날짜")
      } else if (payload.op === "BETWEEN") {
        const r = v as { from: string; to: string }
        if (!r || !isLocalDate(r.from) || !isLocalDate(r.to)) bad("날짜 범위")
      } else bad("날짜 연산자")
      break
    case "time_range": {
      const r = v as { from: string; to: string }
      if (payload.op !== "BETWEEN" || !r || !isLocalTime(r.from) || !isLocalTime(r.to) || r.from >= r.to) bad("시간대")
      break
    }
    case "party_size":
      if (payload.op !== "GTE" || !Number.isInteger(v) || (v as number) < 1 || (v as number) > 200) bad("인원")
      break
    case "region":
      if (payload.op !== "EQ" || typeof v !== "string" || !REGIONS[v]) bad("지역")
      break
    case "distance_km":
      if (payload.op === "LTE") {
        if (typeof v !== "number" || v <= 0 || v > 100) bad("거리")
      } else if (payload.op !== "PREFER_LOW") bad("거리 연산자")
      break
    case "parking":
      if (payload.op !== "HAS") bad("주차")
      break
    case "max_price":
      if (payload.op !== "LTE" || !Number.isSafeInteger(v) || (v as number) <= 0) bad("최대 금액")
      break
    case "cheapness":
      if (payload.op !== "PREFER_LOW") bad("저렴함")
      break
    case "indoor":
      if (payload.op !== "EQ" || typeof v !== "boolean") bad("실내/실외")
      break
    case "amenity":
      if (payload.op !== "HAS" || !(AMENITY_KEYS as readonly string[]).includes(String(v))) bad("설비")
      break
    case "ownership":
      if (payload.op !== "EQ" || (v !== "PUBLIC" && v !== "PRIVATE")) bad("시설 유형")
      break
    case "open_24h":
      if (payload.op !== "EQ" || v !== true) bad("24시간 운영")
      break
    case "instant_booking":
      if (payload.op !== "EQ" || v !== true) bad("즉시 예약")
      break
    default:
      if (spec!.kind === "SEMANTIC" && !["PREFER", "PREFER_HIGH", "PREFER_LOW"].includes(payload.op)) bad("의미 조건 연산자")
  }
}

/** 조건 칩 라벨 (화면 표시용, 값 아님) */
export function conditionLabel(facet: string, payload: ConditionPayload, mode: ConditionMode, priority: Priority | null): string {
  const base = payload.label ?? FACETS.find((f) => f.facet === facet)?.label ?? facet
  if (mode === "RANK") {
    const strength = priority === "HIGH" ? "중요" : priority === "MEDIUM" ? "선호" : "참고"
    return `${base} (${strength})`
  }
  if (facet === "parking" || facet === "amenity") return `${base} 필수`
  return base
}

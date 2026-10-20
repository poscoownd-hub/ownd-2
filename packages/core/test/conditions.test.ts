import { test } from "node:test"
import assert from "node:assert/strict"
import { parseUtterance } from "../src/domain/parser.ts"
import { applyProposals, type ConditionProposal } from "../src/domain/conditions.ts"
import { newId } from "../src/contract/ids.ts"
import { addDays } from "../src/domain/time.ts"
import * as search from "../src/services/search.ts"
import { makeEnv, session } from "./helpers.ts"

const NOW = new Date("2026-10-02T03:00:00Z") // 2026-10-02(금) 12:00 KST
const ctx = { now: NOW, timezone: "Asia/Seoul", hasSearchCenter: false }
const val = (text: string, facet: string) => parseUtterance(text, ctx).values.find((v) => v.facet === facet)

test("결정론 파서: 날짜·시간·인원·금액·지역·설비", () => {
  assert.equal(val("오늘", "date")!.payload.value, "2026-10-02")
  assert.equal(val("내일", "date")!.payload.value, "2026-10-03")
  assert.equal(val("모레", "date")!.payload.value, "2026-10-04")
  assert.equal(val("이번 주 토요일", "date")!.payload.value, "2026-10-03")
  assert.equal(val("10월 12일", "date")!.payload.value, "2026-10-12")
  assert.deepEqual(val("저녁 7시", "time_range")!.payload.value, { from: "19:00", to: "20:00" })
  assert.deepEqual(val("18시~20시", "time_range")!.payload.value, { from: "18:00", to: "20:00" })
  assert.deepEqual(val("오전", "time_range")!.payload.value, { from: "06:00", to: "12:00" })
  assert.ok(val("7시", "time_range")!.pendingReason, "모호한 시각은 PENDING")
  assert.equal(val("4명", "party_size")!.payload.value, 4)
  assert.equal(val("넷이서", "party_size")!.payload.value, 4)
  const p = val("2만원 이하", "max_price")!
  assert.equal(p.payload.value, 20000)
  assert.equal(p.pendingReason, null)
  assert.equal(val("3만원 이내", "max_price")!.payload.value, 30000)
  assert.equal(val("성수 근처", "region")!.payload.value, "SEOUL_SEONGDONG")
  assert.equal(val("주차", "parking")!.payload.op, "HAS")
  assert.equal(val("샤워", "amenity")!.payload.value, "SHOWER")
})

test("강제성 표현: 꼭=FILTER(필수), 좀/가능하면=선호, 상관없어=철회", () => {
  assert.equal(val("주차는 꼭 돼야 해", "parking")!.modality, "REQUIRED")
  assert.equal(val("주차 되면 좋겠어", "parking")!.modality, "PREFERRED")
  assert.equal(val("주차는 상관없어", "parking")!.modality, "RETRACT")
  assert.equal(val("테니스", "sport")!.modality, "NONE")
})

function prop(facet: string, over: Partial<ConditionProposal> = {}): ConditionProposal {
  return {
    kind: "SET",
    dimension: facet === "cheapness" ? "PRICE" : "ACTIVITY",
    facet,
    identity: facet,
    conditionKind: "STRUCTURED",
    mode: facet === "cheapness" ? "RANK" : "FILTER",
    payload: facet === "cheapness" ? { op: "PREFER_LOW" } : { op: "EQ", value: "TENNIS" },
    priority: facet === "cheapness" ? "LOW" : null,
    status: "ACTIVE",
    confidence: 1,
    pendingReason: null,
    rationale: "test",
    ...over,
  }
}
const actx = (turnId: string) => ({ conversationId: "cnv_1", turnId, now: "2026-10-02T00:00:00Z", taxonomyVersion: "t", judgeVersion: "j", newId: (k: "condition" | "conditionVersion" | "transition") => newId(k) })

test("조건 전이: ADD → 미언급 NO_CHANGE 유지 → UPDATE(새 버전, 같은 ID) → REMOVE(ENDED)", () => {
  const r1 = applyProposals([], [prop("sport"), prop("cheapness")], actx("t1"))
  assert.deepEqual(r1.transitions.map((t) => t.action), ["ADD", "ADD"])
  const states1 = r1.conditionUpserts.map((c) => ({ condition: c, version: r1.newVersions.find((v) => v.conditionId === c.conditionId)! }))
  // 2턴: 저렴함 우선순위만 올림. 종목은 언급 없음 → 유지
  const r2 = applyProposals(states1, [prop("cheapness", { priority: "MEDIUM" })], actx("t2"))
  const byFacet = (f: string) => states1.find((s) => s.condition.facet === f)!.condition.conditionId
  const upd = r2.transitions.find((t) => t.conditionId === byFacet("cheapness"))!
  assert.equal(upd.action, "UPDATE")
  assert.equal(r2.newVersions[0].version, 2)
  assert.equal(r2.newVersions[0].conditionId, byFacet("cheapness"))
  assert.equal(r2.transitions.find((t) => t.conditionId === byFacet("sport"))!.action, "NO_CHANGE")
  assert.equal(r2.conditionUpserts.some((c) => c.facet === "sport"), false, "미언급 조건은 새 버전을 만들지 않음")
  // 3턴: 철회
  const states2 = states1.map((s) => (s.condition.facet === "cheapness" ? { condition: r2.conditionUpserts[0], version: r2.newVersions[0] } : s))
  const r3 = applyProposals(states2, [{ ...prop("cheapness"), kind: "RETRACT" }], actx("t3"))
  assert.equal(r3.transitions.find((t) => t.conditionId === byFacet("cheapness"))!.action, "REMOVE")
  assert.equal(r3.newVersions[0].status, "ENDED")
  assert.equal(r3.newVersions[0].version, 3)
})

test("같은 턴의 서로 다른 FILTER 값 → 충돌(PENDING + 확인 질문)", () => {
  const r = applyProposals([], [prop("sport"), prop("sport", { payload: { op: "EQ", value: "FUTSAL" } })], actx("t1"))
  assert.equal(r.conflicts.length, 1)
  assert.equal(r.newVersions[0].status, "PENDING")
})

test("서비스: 미언급 유지, '좀 더 저렴한' = cheapness 우선순위 상향 UPDATE, PENDING은 실행에 미적용", async () => {
  const env = await makeEnv()
  const sid = await session(env, "usr_a")
  const conv = await search.createConversation(env.ctx, "usr_a", sid)
  const t1 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "4명이 테니스 칠 건데 시원하고 너무 비싸지 않은 곳", idempotencyKey: "k1" })
  const cheap1 = t1.conditions.find((c) => c.condition.facet === "cheapness")!
  assert.equal(cheap1.version.priority, "LOW")
  assert.ok(t1.execution)
  const t2 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "좀 더 저렴한 곳", idempotencyKey: "k2" })
  const cheap2 = t2.conditions.find((c) => c.condition.facet === "cheapness")!
  assert.equal(cheap2.condition.conditionId, cheap1.condition.conditionId)
  assert.equal(cheap2.version.version, 2)
  assert.equal(cheap2.version.priority, "MEDIUM")
  // 미언급 조건(종목·인원·시원함) 유지
  for (const f of ["sport", "party_size", "cool"]) {
    const tr = t2.transitions.find((t) => t.conditionId === t2.conditions.find((c) => c.condition.facet === f)!.condition.conditionId)!
    assert.equal(tr.action, "NO_CHANGE", f)
  }
  // 이전 실행은 이전 조건 버전을 그대로 가리킨다
  const old = await search.getExecution(env.ctx, "usr_a", t1.execution!.execution.executionId)
  assert.ok(old.executionConditions.some((e) => e.conditionVersionId === cheap1.version.conditionVersionId))
  assert.ok(!old.executionConditions.some((e) => e.conditionVersionId === cheap2.version.conditionVersionId))
  // 모호한 "7시" → PENDING, 실행에 포함 안 됨
  const t3 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "7시", idempotencyKey: "k3" })
  const pending = t3.conditions.find((c) => c.condition.facet === "time_range")!
  assert.equal(pending.version.status, "PENDING")
  assert.ok(t3.confirmations.length >= 1)
  assert.ok(!t3.execution!.executionConditions.some((e) => e.conditionVersionId === pending.version.conditionVersionId))
  // 같은 멱등키 재전송 → 같은 응답, 턴 증가 없음
  const again = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "7시", idempotencyKey: "k3" })
  assert.equal(again.turn.turnId, t3.turn.turnId)
  assert.equal((await search.getConversation(env.ctx, "usr_a", conv.conversationId)).turns.length, 3)
  // 내일 날짜 FILTER 적용 확인
  const t4 = await search.postTurn(env.ctx, "usr_a", conv.conversationId, { sessionId: sid, text: "내일", idempotencyKey: "k4" })
  assert.equal(t4.conditions.find((c) => c.condition.facet === "date")!.version.payload.value, addDays(env.today, 1))
})

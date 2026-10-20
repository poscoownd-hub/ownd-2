import { test } from "node:test"
import assert from "node:assert/strict"
import { combineScore, compareCandidates, fitCheapness, fitTimeRange, normalizeWeights } from "../src/domain/ranking.ts"
import { computeAvailability } from "../src/domain/availability.ts"
import { quoteRefund, DEFAULT_POLICY_RULES } from "../src/domain/cancellationPolicy.ts"

test("가중치 정규화: LOW=1, MEDIUM=2, HIGH=4 → 합으로 나눔", () => {
  const w = normalizeWeights([
    { id: "a", priority: "LOW" },
    { id: "b", priority: "MEDIUM" },
    { id: "c", priority: "HIGH" },
  ])
  assert.equal(w.a, 1 / 7)
  assert.equal(w.b, 2 / 7)
  assert.equal(w.c, 4 / 7)
  assert.ok(Math.abs(w.a + w.b + w.c - 1) < 1e-12)
  assert.deepEqual(normalizeWeights([]), {})
})

test("근거 부족(fit=null) 조건은 제외하고 남은 가중치를 재정규화", () => {
  const w = normalizeWeights([
    { id: "cool", priority: "LOW" },
    { id: "cheap", priority: "MEDIUM" },
  ])
  const r = combineScore(w, [
    { id: "cool", fit: null },
    { id: "cheap", fit: 0.5 },
  ])
  assert.deepEqual(r.excluded, ["cool"])
  assert.equal(r.appliedWeights.cheap, 1)
  assert.equal(r.finalScore, 0.5)
  const r2 = combineScore(w, [
    { id: "cool", fit: 1 },
    { id: "cheap", fit: 0 },
  ])
  assert.equal(r2.finalScore, Math.round((1 / 3) * 1e6) / 1e6)
})

test("fit 함수는 0~1, 결정론 보조정렬은 점수→시작→거리→가격→ID", () => {
  assert.equal(fitCheapness(10000, 10000, 30000), 1)
  assert.equal(fitCheapness(30000, 10000, 30000), 0)
  assert.equal(fitCheapness(20000, 20000, 20000), 1)
  assert.equal(fitTimeRange("19:00", "19:00", "20:00"), 1)
  assert.ok(fitTimeRange("16:00", "19:00", "20:00") < 1)
  const base = { finalScore: 0.5, availableSlotCount: 3, earliestStart: "2026-10-03T10:00:00.000Z", distanceKm: 1, price: 10000 }
  const list = [
    { ...base, facilityId: "fac_b" },
    { ...base, facilityId: "fac_a" },
    { ...base, facilityId: "fac_c", price: 9000 },
    { ...base, facilityId: "fac_d", finalScore: 0.9 },
  ]
  const sorted = [...list].sort(compareCandidates(true)).map((x) => x.facilityId)
  assert.deepEqual(sorted, ["fac_d", "fac_c", "fac_a", "fac_b"])
  // 같은 입력이면 항상 같은 순서
  assert.deepEqual([...list].reverse().sort(compareCandidates(true)).map((x) => x.facilityId), sorted)
})

test("가용성 단일 규칙의 우선순위", () => {
  const now = new Date("2026-10-02T00:00:00Z")
  const future = { status: "OPEN" as const, startsAt: "2026-10-03T00:00:00Z" }
  const base = { slot: future, spaceActive: true, facilityActive: true, bookings: [], hasPrice: true, now }
  assert.equal(computeAvailability(base), "AVAILABLE")
  assert.equal(computeAvailability({ ...base, hasPrice: false }), "NO_PRICE")
  assert.equal(computeAvailability({ ...base, bookings: [{ status: "PENDING_PAYMENT", holdExpiresAt: "2026-10-02T00:05:00Z" }] }), "HELD")
  assert.equal(computeAvailability({ ...base, bookings: [{ status: "PENDING_PAYMENT", holdExpiresAt: "2026-10-01T23:59:00Z" }] }), "AVAILABLE")
  assert.equal(computeAvailability({ ...base, bookings: [{ status: "CONFIRMED", holdExpiresAt: null }] }), "BOOKED")
  assert.equal(computeAvailability({ ...base, slot: { ...future, startsAt: "2026-10-01T00:00:00Z" }, bookings: [{ status: "CONFIRMED", holdExpiresAt: null }] }), "PAST")
  assert.equal(computeAvailability({ ...base, slot: { ...future, status: "BLOCKED" } }), "BLOCKED")
  assert.equal(computeAvailability({ ...base, spaceActive: false, slot: { ...future, status: "BLOCKED" } }), "CLOSED")
})

test("취소 정책: 24시간 전 100%, 이후 0%, 사업자 취소 100%", () => {
  const now = new Date("2026-10-02T00:00:00Z")
  const paid = { amount: 30000, currency: "KRW" as const }
  const p = { rules: DEFAULT_POLICY_RULES }
  assert.equal(quoteRefund(p, "2026-10-03T01:00:00Z", now, paid, "USER").refundAmount.amount, 30000)
  assert.equal(quoteRefund(p, "2026-10-02T23:00:00Z", now, paid, "USER").refundAmount.amount, 0)
  assert.equal(quoteRefund(p, "2026-10-02T23:00:00Z", now, paid, "OPERATOR").refundAmount.amount, 30000)
  assert.equal(quoteRefund(p, "2026-10-01T23:00:00Z", now, paid, "USER").allowed, false)
})

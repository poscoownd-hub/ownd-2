import assert from "node:assert/strict"
import { test } from "node:test"
import { initialPreview, previewReducer } from "../src/lib/bookingPreview.ts"

test("시간 선택 전에는 신청 확인으로 진행하지 않는다", () => {
  const state = initialPreview("2026-10-26")
  assert.equal(previewReducer(state, { type: "review" }).step, "select")
})

test("선택한 시간과 인원이 확인 화면에 유지되고 날짜 변경 시 시간 선택이 풀린다", () => {
  let state = initialPreview("2026-10-26")
  state = previewReducer(state, { type: "time", time: "19:00" })
  state = previewReducer(state, { type: "party", party: 10 })
  state = previewReducer(state, { type: "review" })
  assert.deepEqual(state, { date: "2026-10-26", time: "19:00", party: 10, step: "review" })
  state = previewReducer(state, { type: "date", date: "2026-10-27" })
  assert.equal(state.time, null)
  assert.equal(state.step, "select")
  assert.equal(state.party, 10)
})

test("체험 인원은 1~30명이고 완료는 확인 화면에서만 가능하다", () => {
  const state = initialPreview("2026-10-26")
  assert.equal(previewReducer(state, { type: "party", party: 0 }).party, 1)
  assert.equal(previewReducer(state, { type: "party", party: 40 }).party, 30)
  assert.equal(previewReducer(state, { type: "complete" }).step, "select")
  const picked = previewReducer(state, { type: "time", time: "19:00" })
  const reviewed = previewReducer(picked, { type: "review" })
  assert.equal(previewReducer(reviewed, { type: "complete" }).step, "complete")
  assert.equal(previewReducer(reviewed, { type: "edit" }).time, "19:00")
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import * as workoutLogs from "../src/services/workoutLogs.ts"
import { makeEnv } from "./helpers.ts"

const isCode = (code: string) => (error: unknown) => error instanceof OwndError && error.code === code
const validInput = (date: string) => ({
  date,
  weightTraining: ["스쿼트", "벤치 프레스"],
  cardio: { type: "러닝", durationMinutes: 35 },
  targetArea: "하체",
  review: "자세에 집중했다.",
})

test("운동일지는 사용자별로 저장하고 해당 사용자의 최신 날짜 순으로만 조회한다", async () => {
  const env = await makeEnv()
  const saved = await workoutLogs.createWorkoutLog(env.ctx, "usr_a", validInput(env.today))

  assert.equal(saved.userId, "usr_a")
  assert.match(saved.logId, /^wlog_[a-f0-9]{20}$/)
  assert.equal(saved.date, env.today)
  assert.deepEqual(saved.weightTraining, ["스쿼트", "벤치 프레스"])
  assert.deepEqual(saved.cardio, { type: "러닝", durationMinutes: 35 })
  assert.deepEqual((await workoutLogs.listWorkoutLogs(env.ctx, "usr_a")).items, [saved])
  assert.deepEqual((await workoutLogs.listWorkoutLogs(env.ctx, "usr_b")).items, [])
  assert.equal(await env.repo.read((store) => store.count("workoutLogs", { userId: "usr_a" })), 1)
})

test("운동일지는 날짜와 운동 내용을 검증하고 빈 일지는 저장하지 않는다", async () => {
  const env = await makeEnv()
  const input = validInput(env.today)

  await assert.rejects(workoutLogs.createWorkoutLog(env.ctx, "usr_a", { ...input, date: "2026-02-30" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(workoutLogs.createWorkoutLog(env.ctx, "usr_a", { ...input, weightTraining: [], cardio: { type: "", durationMinutes: null } }), isCode("VALIDATION_FAILED"))
  await assert.rejects(workoutLogs.createWorkoutLog(env.ctx, "usr_a", { ...input, cardio: { type: "러닝", durationMinutes: 0 } }), isCode("VALIDATION_FAILED"))
  await assert.rejects(workoutLogs.createWorkoutLog(env.ctx, "usr_a", { ...input, weightTraining: ["x".repeat(81)] }), isCode("VALIDATION_FAILED"))
  assert.equal(await env.repo.read((store) => store.count("workoutLogs")), 0)
})

test("운동일지 수정·삭제는 소유자만 가능하고 다른 사용자의 존재를 노출하지 않는다", async () => {
  const env = await makeEnv()
  const saved = await workoutLogs.createWorkoutLog(env.ctx, "usr_a", validInput(env.today))
  const changed = { ...validInput(env.today), weightTraining: ["레그 프레스"], cardio: { type: "", durationMinutes: null }, targetArea: "하체", review: "수정한 기록" }

  await assert.rejects(workoutLogs.updateWorkoutLog(env.ctx, "usr_b", saved.logId, changed), isCode("NOT_FOUND"))
  await assert.rejects(workoutLogs.deleteWorkoutLog(env.ctx, "usr_b", saved.logId), isCode("NOT_FOUND"))
  const updated = await workoutLogs.updateWorkoutLog(env.ctx, "usr_a", saved.logId, changed)
  assert.deepEqual(updated.weightTraining, ["레그 프레스"])
  assert.deepEqual(updated.cardio, { type: "", durationMinutes: null })
  assert.equal(updated.review, "수정한 기록")
  assert.deepEqual(await workoutLogs.deleteWorkoutLog(env.ctx, "usr_a", saved.logId), { ok: true })
  assert.equal(await env.repo.read((store) => store.count("workoutLogs", { userId: "usr_a" })), 0)
})

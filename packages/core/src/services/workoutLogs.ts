import type { CreateWorkoutLogReq, UpdateWorkoutLogReq, WorkoutLog } from "../contract/workoutLogs.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import type { Store } from "../ports/repository.ts"
import { type Ctx, nowIso } from "./context.ts"

const MAX_WEIGHT_TRAINING_ITEMS = 20
const MAX_EXERCISE_NAME = 80
const MAX_CARDIO_NAME = 80
const MAX_TARGET_AREA = 120
const MAX_REVIEW = 500

function invalid(message: string): never {
  throw new OwndError("VALIDATION_FAILED", message)
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split("-").map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day!))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

function optionalText(value: unknown, label: string, max: number): string {
  if (value === undefined || value === null) return ""
  if (typeof value !== "string") return invalid(`${label}을(를) 확인해주세요.`)
  const text = value.trim()
  if (text.length > max) return invalid(`${label}은(는) ${max}자 이내로 입력해주세요.`)
  return text
}

function normalize(input: CreateWorkoutLogReq): Omit<WorkoutLog, "logId" | "userId" | "createdAt" | "updatedAt"> {
  if (!input || typeof input !== "object" || !isValidDate(input.date)) invalid("운동 날짜를 올바르게 입력해주세요.")
  if (!Array.isArray(input.weightTraining) || input.weightTraining.length > MAX_WEIGHT_TRAINING_ITEMS)
    invalid(`웨이트 운동은 ${MAX_WEIGHT_TRAINING_ITEMS}개까지 입력할 수 있어요.`)

  const weightTraining = input.weightTraining.map((item) => {
    if (typeof item !== "string") return invalid("운동명을 확인해주세요.")
    const text = item.trim()
    if (text.length > MAX_EXERCISE_NAME) return invalid(`운동명은 ${MAX_EXERCISE_NAME}자 이내로 입력해주세요.`)
    return text
  }).filter(Boolean)

  const cardioInput = input.cardio
  if (!cardioInput || typeof cardioInput !== "object") invalid("유산소 운동 정보를 확인해주세요.")
  if (typeof cardioInput.type !== "string") invalid("유산소 종목을 확인해주세요.")
  const cardioType = cardioInput.type.trim()
  if (cardioType.length > MAX_CARDIO_NAME) invalid(`유산소 종목은 ${MAX_CARDIO_NAME}자 이내로 입력해주세요.`)
  const durationMinutes = cardioInput.durationMinutes ?? null
  if (durationMinutes !== null && (!Number.isSafeInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440))
    invalid("유산소 시간은 1~1440분으로 입력해주세요.")
  if (!cardioType && durationMinutes !== null) invalid("유산소 종목을 먼저 입력해주세요.")
  if (!weightTraining.length && !cardioType) invalid("웨이트 또는 유산소 운동을 하나 이상 입력해주세요.")

  return {
    date: input.date,
    weightTraining,
    cardio: { type: cardioType, durationMinutes: cardioType ? durationMinutes : null },
    targetArea: optionalText(input.targetArea, "운동 부위", MAX_TARGET_AREA),
    review: optionalText(input.review, "한줄평", MAX_REVIEW),
  }
}

async function activeUser(store: Store, userId: string): Promise<void> {
  const user = await store.get("users", { userId })
  if (!user || user.status !== "ACTIVE") throw new OwndError("NOT_FOUND", "사용자를 찾을 수 없어요.")
}

async function ownedLog(store: Store, userId: string, logId: string): Promise<WorkoutLog> {
  const log = await store.get("workoutLogs", { logId })
  if (!log || log.userId !== userId) throw new OwndError("NOT_FOUND", "운동일지를 찾을 수 없어요.")
  return log
}

export async function createWorkoutLog(ctx: Ctx, userId: string, input: CreateWorkoutLogReq): Promise<WorkoutLog> {
  const fields = normalize(input)
  const at = nowIso(ctx)
  const log: WorkoutLog = { logId: newId("workoutLog"), userId, ...fields, createdAt: at, updatedAt: at }
  await ctx.repo.tx(async (store) => {
    await activeUser(store, userId)
    await store.insert("workoutLogs", log)
  })
  return log
}

export async function listWorkoutLogs(ctx: Ctx, userId: string): Promise<{ items: WorkoutLog[] }> {
  return ctx.repo.read(async (store) => {
    await activeUser(store, userId)
    return { items: await store.find("workoutLogs", { userId }, { orderBy: [["date", "desc"], ["createdAt", "desc"]] }) }
  })
}

export async function updateWorkoutLog(ctx: Ctx, userId: string, logId: string, input: UpdateWorkoutLogReq): Promise<WorkoutLog> {
  const fields = normalize(input)
  const updatedAt = nowIso(ctx)
  return ctx.repo.tx(async (store) => {
    await ownedLog(store, userId, logId)
    await store.update("workoutLogs", { logId, userId }, { ...fields, updatedAt })
    const updated = await store.get("workoutLogs", { logId, userId })
    if (!updated) throw new OwndError("NOT_FOUND", "운동일지를 찾을 수 없어요.")
    return updated
  })
}

export async function deleteWorkoutLog(ctx: Ctx, userId: string, logId: string): Promise<{ ok: true }> {
  return ctx.repo.tx(async (store) => {
    await ownedLog(store, userId, logId)
    await store.remove("workoutLogs", { logId, userId })
    return { ok: true }
  })
}

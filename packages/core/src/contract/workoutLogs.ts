import type { LocalDate } from "./entities.ts"

/** 운동 중심 개인 일지. 생활·체성분 정보와 공개 피드는 범위에서 제외한다. */
export interface WorkoutCardio {
  type: string
  durationMinutes: number | null
}

export interface CreateWorkoutLogReq {
  date: LocalDate
  weightTraining: string[]
  cardio: WorkoutCardio
  targetArea: string
  review: string
}

export type UpdateWorkoutLogReq = CreateWorkoutLogReq

export interface WorkoutLog extends CreateWorkoutLogReq {
  logId: string
  userId: string
  createdAt: string
  updatedAt: string
}

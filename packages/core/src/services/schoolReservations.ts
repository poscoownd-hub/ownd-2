import type { CreateSchoolReservationReq, SchoolReservation } from "../contract/schools.ts"
import { OwndError } from "../contract/errors.ts"
import { newId } from "../contract/ids.ts"
import { SCHOOL_FACILITY_OPTIONS, SCHOOL_FACILITIES } from "../domain/schools.ts"
import { toLocalDate } from "../domain/time.ts"
import { type Ctx, mustGet, nowIso } from "./context.ts"

function requiredText(value: unknown, name: string, max: number): string {
  if (typeof value !== "string") throw new OwndError("VALIDATION_FAILED", `${name}을(를) 입력해주세요.`)
  const text = value.trim()
  if (!text || text.length > max) throw new OwndError("VALIDATION_FAILED", `${name}은(는) 1~${max}자여야 해요.`)
  return text
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split("-").map(Number)
  const date = new Date(Date.UTC(year!, month! - 1, day!))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day
}

function validTime(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
}

export async function createReservation(ctx: Ctx, userId: string, input: CreateSchoolReservationReq): Promise<SchoolReservation> {
  const schoolId = requiredText(input.schoolId, "학교", 80)
  const catalogSchool = SCHOOL_FACILITIES.find((item) => item.id === schoolId)
  const schoolName = catalogSchool?.name ?? requiredText(input.schoolName, "학교명", 120)
  const schoolAddress = catalogSchool?.address ?? requiredText(input.schoolAddress, "학교 주소", 300)
  if (!Array.isArray(input.facilityNames) || input.facilityNames.length === 0 || input.facilityNames.length > SCHOOL_FACILITY_OPTIONS.length || new Set(input.facilityNames).size !== input.facilityNames.length || input.facilityNames.some((name) => !SCHOOL_FACILITY_OPTIONS.includes(name)))
    throw new OwndError("VALIDATION_FAILED", "문의할 시설을 하나 이상 올바르게 선택해주세요.")
  if (!validDate(input.date)) throw new OwndError("VALIDATION_FAILED", "예약 날짜를 올바르게 입력해주세요.")
  if (input.date < toLocalDate(ctx.clock.now(), "Asia/Seoul")) throw new OwndError("VALIDATION_FAILED", "오늘 이후 날짜를 선택해주세요.")
  if (!validTime(input.startTime) || !validTime(input.endTime) || input.endTime <= input.startTime)
    throw new OwndError("VALIDATION_FAILED", "예약 종료 시간은 시작 시간보다 늦어야 해요.")
  const purpose = requiredText(input.purpose, "사용 목적", 160)
  const userName = requiredText(input.userName, "신청자 이름", 40)
  if (typeof input.userPhone !== "string" || !/^01[016789]-?\d{3,4}-?\d{4}$/.test(input.userPhone.trim()))
    throw new OwndError("VALIDATION_FAILED", "연락처 형식이 올바르지 않아요.")
  const message = typeof input.message === "string" ? input.message.trim() : ""
  if (message.length > 500) throw new OwndError("VALIDATION_FAILED", "추가 요청사항은 500자 이내로 입력해주세요.")
  const at = nowIso(ctx)
  const row: SchoolReservation = {
    reservationId: newId("schoolReservation"),
    userId,
    schoolId,
    schoolName,
    schoolAddress,
    facilityNames: [...input.facilityNames],
    date: input.date,
    startTime: input.startTime,
    endTime: input.endTime,
    purpose,
    userName,
    userPhone: input.userPhone.trim(),
    message,
    status: "PENDING",
    createdAt: at,
    updatedAt: at,
  }
  await ctx.repo.tx(async (store) => {
    await mustGet(store.get("users", { userId }), "사용자", { userId })
    await store.insert("schoolReservations", row)
  })
  return row
}

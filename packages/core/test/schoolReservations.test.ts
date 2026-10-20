import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import * as schoolReservations from "../src/services/schoolReservations.ts"
import { makeEnv } from "./helpers.ts"
import { addDays } from "../src/domain/time.ts"

const isCode = (code: string) => (e: unknown) => e instanceof OwndError && e.code === code
const validInput = (date: string) => ({
  schoolId: "1",
  facilityNames: ["운동장", "다목적강당"],
  date,
  startTime: "18:00",
  endTime: "20:00",
  purpose: "동호회 풋살 경기",
  userName: "테스트 사용자",
  userPhone: "010-1234-5678",
  message: "주차장 이용 문의",
})

test("학교 예약 문의는 카탈로그 학교·시설을 확인해 PENDING으로 저장하고 사용자 소유를 유지한다", async () => {
  const env = await makeEnv()
  const saved = await schoolReservations.createReservation(env.ctx, "usr_a", validInput(addDays(env.today, 1)))
  assert.equal(saved.userId, "usr_a")
  assert.equal(saved.schoolId, "1")
  assert.equal(saved.schoolName, "인천명선초등학교")
  assert.deepEqual(saved.facilityNames, ["운동장", "다목적강당"])
  assert.equal(saved.status, "PENDING")
  assert.equal(saved.userPhone, "010-1234-5678")
  assert.equal(await env.repo.read((s) => s.count("schoolReservations", { userId: "usr_a" })), 1)
  assert.equal(await env.repo.read((s) => s.count("bookings")), 0)
})

test("Kakao 학교 검색 결과는 제공된 학교 ID·이름·주소를 문의에 저장한다", async () => {
  const env = await makeEnv()
  const input = {
    ...validInput(addDays(env.today, 1)),
    schoolId: "kakao-12345",
    schoolName: "새봄초등학교",
    schoolAddress: "서울특별시 강서구 예시로 12",
    facilityNames: ["운동장"],
  }
  const saved = await schoolReservations.createReservation(env.ctx, "usr_a", input)
  assert.equal(saved.schoolId, "kakao-12345")
  assert.equal(saved.schoolName, "새봄초등학교")
  assert.equal(saved.schoolAddress, "서울특별시 강서구 예시로 12")
  assert.equal(saved.status, "PENDING")
})

test("학교 예약 문의는 허용되지 않은 학교·시설과 잘못된 날짜·시간·연락처를 거부한다", async () => {
  const env = await makeEnv()
  const input = validInput(addDays(env.today, 1))
  await assert.rejects(schoolReservations.createReservation(env.ctx, "usr_a", { ...input, schoolId: "unknown" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(schoolReservations.createReservation(env.ctx, "usr_a", { ...input, facilityNames: ["교장실"] }), isCode("VALIDATION_FAILED"))
  await assert.rejects(schoolReservations.createReservation(env.ctx, "usr_a", { ...input, date: "2026-02-30" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(schoolReservations.createReservation(env.ctx, "usr_a", { ...input, date: addDays(env.today, -1) }), isCode("VALIDATION_FAILED"))
  await assert.rejects(schoolReservations.createReservation(env.ctx, "usr_a", { ...input, startTime: "20:00", endTime: "18:00" }), isCode("VALIDATION_FAILED"))
  await assert.rejects(schoolReservations.createReservation(env.ctx, "usr_a", { ...input, userPhone: "010-12-34" }), isCode("VALIDATION_FAILED"))
  assert.equal(await env.repo.read((s) => s.count("schoolReservations")), 0)
})

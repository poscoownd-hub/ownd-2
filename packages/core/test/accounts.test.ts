// 계정·세션 회귀 테스트 (네이티브 런타임 검증 중 발견한 두 문제)
import { test } from "node:test"
import assert from "node:assert/strict"
import { OwndError } from "../src/contract/errors.ts"
import * as accounts from "../src/services/accounts.ts"
import * as facilities from "../src/services/facilities.ts"
import { makeEnv } from "./helpers.ts"

test("없는 세션·남의 세션은 401(UNAUTHENTICATED) — 앱이 로그인 화면으로 돌아갈 수 있게", async () => {
  const env = await makeEnv()
  await assert.rejects(accounts.touchSession(env.ctx, "usr_a", "ses_does_not_exist"), (e: unknown) => e instanceof OwndError && e.code === "UNAUTHENTICATED" && e.httpStatus === 401)
  const { session } = await accounts.devLoginUser(env.ctx, "usr_b")
  await assert.rejects(accounts.touchSession(env.ctx, "usr_a", session.sessionId), (e: unknown) => e instanceof OwndError && e.code === "UNAUTHENTICATED")
  await accounts.touchSession(env.ctx, "usr_b", session.sessionId) // 본인 세션은 통과
})

test("사업자 로그인의 시설 순서 = 시설 목록 순서(시설명 오름차순) — 기본 선택 시설이 목록 맨 위와 같다", async () => {
  const env = await makeEnv()
  // 기존 "테스트 테니스장" 뒤에 이름순으로 앞서는 시설을 나중에 만든다 → 멤버십 생성 순서와 이름 순서가 달라진다
  const base = (await facilities.ownerFacilities(env.ctx, "opr_t"))[0]!
  await facilities.createFacility(env.ctx, "opr_t", { ...base, name: "가나 배드민턴장", sports: ["BADMINTON"], externalBookingUrl: null })
  const login = await accounts.devLoginOperator(env.ctx, "opr_t")
  const list = await facilities.ownerFacilities(env.ctx, "opr_t")
  assert.deepEqual(login.facilityIds, list.map((f) => f.facilityId))
  assert.equal(list[0]!.name, "가나 배드민턴장")
})

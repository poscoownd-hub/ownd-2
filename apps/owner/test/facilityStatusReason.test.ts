import assert from "node:assert/strict"
import test from "node:test"
import { facilityReasonPolicy } from "../src/components/facilityStatusReason.ts"

test("activating a facility does not require or submit a stale change reason", () => {
  assert.deepEqual(facilityReasonPolicy("status", "ACTIVE", "기존 사유"), {
    required: false,
    value: undefined,
  })
})

test("suspending a facility still requires a trimmed change reason", () => {
  assert.deepEqual(facilityReasonPolicy("status", "SUSPENDED", "  공사 중  "), {
    required: true,
    value: "공사 중",
  })
})

test("other facility edits still require a trimmed change reason", () => {
  assert.deepEqual(facilityReasonPolicy("name", "ACTIVE", "  상호 변경  "), {
    required: true,
    value: "상호 변경",
  })
})

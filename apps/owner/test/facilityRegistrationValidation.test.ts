import assert from "node:assert/strict"
import test from "node:test"
import { facilityRegistrationMessage } from "../src/components/facilityRegistrationValidation.ts"

test("an attempted incomplete facility step shows the required-fields message", () => {
  assert.equal(facilityRegistrationMessage(1, 1, false, false), "필수 항목을 전부 작성해주세요.")
})

test("a complete facility step does not show the required-fields message", () => {
  assert.equal(facilityRegistrationMessage(1, 1, true, false), null)
})

test("an attempted incomplete space step shows the required-fields message", () => {
  assert.equal(facilityRegistrationMessage(2, 2, true, false), "필수 항목을 전부 작성해주세요.")
})

test("the message stays hidden before the user attempts to continue", () => {
  assert.equal(facilityRegistrationMessage(1, null, false, false), null)
})

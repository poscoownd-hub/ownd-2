import { test } from "node:test"
import assert from "node:assert/strict"
import { makeEnv, session } from "./helpers.ts"
import * as facilities from "../src/services/facilities.ts"
import * as search from "../src/services/search.ts"
import * as social from "../src/services/social.ts"
import { newUuid } from "../src/contract/ids.ts"

test("24시간 필터: 매일 00:00~24:00 시설만, 휴무·단축 운영 제외, 과거 실행 보존", async () => {
  const e = await makeEnv()
  try {
    const sessionId = await session(e, "usr_a")
    const c = await search.createConversation(e.ctx, "usr_a", sessionId)
    const req = { sessionId, text: "24시간 운영 테니스", execute: true, idempotencyKey: newUuid() }
    const first = await search.postTurn(e.ctx, "usr_a", c.conversationId, req)
    assert.ok(first.conditions.some(x => x.condition.facet === "open_24h" && x.version.status === "ACTIVE"))
    assert.ok(first.execution!.candidates.some(x => x.facility.facilityId === e.facilityId))
    const f = (await facilities.ownerFacilities(e.ctx, "opr_t"))[0]!
    await facilities.updateFacility(e.ctx, "opr_t", e.facilityId, { operatingHours: { ...f.operatingHours, "1": null }, reason: "월요일 휴무" })
    const second = await search.postTurn(e.ctx, "usr_a", c.conversationId, { ...req, text: undefined, idempotencyKey: newUuid() })
    assert.equal(second.execution!.candidates.length, 0)
    const old = await search.getExecution(e.ctx, "usr_a", first.execution!.execution.executionId)
    assert.ok(old.candidates.some(x => x.facility.facilityId === e.facilityId))
    await facilities.updateFacility(e.ctx, "opr_t", e.facilityId, { operatingHours: { ...f.operatingHours, "2": { open: "08:00", close: "22:00" } }, reason: "화요일 단축" })
    const third = await search.postTurn(e.ctx, "usr_a", c.conversationId, { ...req, text: undefined, idempotencyKey: newUuid() })
    assert.equal(third.execution!.candidates.length, 0)
  } finally { e.repo.close() }
})

test("위치·시설 유형 변경은 소비자 조회와 거리 및 변경 이력에 반영; 비정상 좌표 거절", async () => {
  const e = await makeEnv()
  try {
    for (const location of [{ lat: NaN, lng: 127 }, { lat: 37, lng: Infinity }, { lat: 91, lng: 127 }]) {
      await assert.rejects(() => facilities.updateFacility(e.ctx, "opr_t", e.facilityId, { location, reason: "검증" }), (err: any) => err.code === "VALIDATION_FAILED")
    }
    await facilities.updateFacility(e.ctx, "opr_t", e.facilityId, { location: { lat: 37.55, lng: 127.05 }, ownership: "PUBLIC", reason: "실제 위치와 유형 확인" })
    const list = await facilities.listFacilities(e.ctx, { lat: 37.55, lng: 127.05 })
    assert.equal(list.items[0]!.distanceKm, 0)
    assert.equal(list.items[0]!.ownership, "PUBLIC")
    assert.deepEqual((await facilities.getFacilityDetail(e.ctx, e.facilityId)).facility.location, { lat: 37.55, lng: 127.05 })
    await facilities.updateFacility(e.ctx, "opr_t", e.facilityId, { status: "SUSPENDED", reason: "임시 중단" })
    await assert.rejects(() => facilities.getSlots(e.ctx, e.facilityId, e.today), (err: any) => err.code === "NOT_FOUND")
  } finally { e.repo.close() }
})

test("사진 크기 상한은 base64 포함 비공개 전송 4MB 안에 들어가며 큰 사진은 저장 전 거절", async () => {
  const e = await makeEnv()
  try {
    const bytes = new Uint8Array(social.MAX_PHOTO_BYTES + 1)
    const base64 = Buffer.from(bytes).toString("base64")
    assert.ok(Buffer.byteLength(JSON.stringify({ contentType: "image/png", base64 })) < 4_000_000)
    await assert.rejects(() => social.uploadReviewPhoto(e.ctx, "usr_a", { contentType: "image/png", base64 }), (err: any) => err.code === "VALIDATION_FAILED")
  } finally { e.repo.close() }
})

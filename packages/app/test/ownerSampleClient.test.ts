import { test } from "node:test"
import assert from "node:assert/strict"
import { createApiClient } from "@ownd/core/client"
import { createOwnerSampleClient } from "../src/ownerSampleClient.ts"
import { OWNER_SAMPLE_FACILITY_ID } from "../src/ownerSample.ts"

function setup() {
  let sample = true
  let liveAuthReads = 0
  const live = createApiClient({ baseUrl: "https://example.invalid/api", getAuth: () => { liveAuthReads++; throw new Error("live API must not run in sample mode") } })
  return { api: createOwnerSampleClient(live, () => sample, () => new Date("2026-10-20T03:00:00Z")), live, setSample: (v: boolean) => { sample = v }, authReads: () => liveAuthReads }
}

test("샘플 조회·집계·알림 읽음은 운영 API나 인증 토큰을 사용하지 않는다", async () => {
  const { api, authReads } = setup()
  assert.equal((await api.owner.facilities()).items.length, 1)
  assert.ok((await api.owner.dashboard(OWNER_SAMPLE_FACILITY_ID, { from: "2026-10-14", to: "2026-10-20" })).totals.netRevenue.value! > 0)
  await api.syncVersion()
  await api.devStatus()
  await api.owner.markNotificationsRead()
  assert.equal((await api.owner.notifications()).unreadCount, 0)
  assert.equal(authReads(), 0)
})

test("샘플 저장·승인·결제 등 미지원 호출은 모두 차단하며 운영 API로 빠지지 않는다", async () => {
  const { api, authReads } = setup()
  await assert.rejects(() => api.owner.approveBooking("bk_real"), /읽기 전용/)
  await assert.rejects(() => api.owner.replyReview("review_real", "reply"), /읽기 전용/)
  await assert.rejects(() => api.owner.updateFacility(OWNER_SAMPLE_FACILITY_ID, { name: "oops" }), /읽기 전용/)
  await assert.rejects(() => api.ownerSession({ displayName: "oops" }), /읽기 전용/)
  assert.equal(authReads(), 0)
})

test("내 계정 세션에서는 원래 클라이언트 기능을 그대로 사용한다", () => {
  const { api, live, setSample } = setup()
  setSample(false)
  assert.equal(api.owner, live.owner)
  assert.equal(api.ownerSession, live.ownerSession)
  assert.equal(api.syncVersion, live.syncVersion)
})

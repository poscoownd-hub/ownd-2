import { test } from "node:test"
import assert from "node:assert/strict"
import { REGIONS } from "@ownd/core/contract"
// Node에서 실행하는 테스트라 Expo 앱의 별도 TS 모듈 경계는 런타임 import로 읽는다.
const { regionCenter, setActivityRegion } = await import(new URL("../../apps/consumer/src/lib/region.ts", import.meta.url).href) as {
  regionCenter: () => { lat: number; lng: number }
  setActivityRegion: (code: string | null) => void
}

test("활동 지역을 정하지 않으면 홈 검색 기준은 인천 연수구", () => {
  setActivityRegion("SEOUL_SONGPA")
  setActivityRegion(null)
  assert.deepEqual(regionCenter(), REGIONS.INCHEON_YEONSU!.center)
  setActivityRegion("SEOUL_SONGPA")
  assert.deepEqual(regionCenter(), REGIONS.SEOUL_SONGPA!.center)
  setActivityRegion(null)
})

import { test } from "node:test"
import assert from "node:assert/strict"
import { searchKeywordPlaces } from "../src/kakaoPlaces.ts"

const school = {
  id: "12345",
  place_name: "인천명선초등학교",
  x: "126.6501",
  y: "37.3892",
  address_name: "인천광역시 연수구 컨벤시아대로 42번길 64",
  road_address_name: "인천광역시 연수구 컨벤시아대로 42번길 64",
  category_name: "교육,학문 > 학교 > 초등학교",
  category_group_code: "SC4",
}

test("Kakao keyword search trims input and sends a global school-category query with no location filter", async () => {
  const received: Array<{ query: string; options: { category_group_code?: string; size: number; page: number } }> = []
  const results = await searchKeywordPlaces(async (query, options) => {
    received.push({ query, options })
    return [school, school]
  }, "  인천명선초등학교  ", "SC4")

  assert.deepEqual(received, [{ query: "인천명선초등학교", options: { category_group_code: "SC4", size: 15, page: 1 } }])
  assert.equal("location" in received[0]!.options, false)
  assert.equal("radius" in received[0]!.options, false)
  assert.deepEqual(results.map((place) => place.id), ["12345"])
  assert.equal(results[0]?.name, "인천명선초등학교")
  assert.equal(results[0]?.address, "인천광역시 연수구 컨벤시아대로 42번길 64")
  assert.equal(results[0]?.distanceKm, null)
})

test("Kakao keyword search does not call the provider for an empty query", async () => {
  let called = false
  const results = await searchKeywordPlaces(async () => {
    called = true
    return [school]
  }, "  ", "SC4")

  assert.equal(called, false)
  assert.deepEqual(results, [])
})

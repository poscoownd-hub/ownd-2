// 실서비스와 같은 좌표·반경·응답 처리. SDK 네트워크만 가짜로 대체한다.
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"
// tools의 NodeNext 설정과 Expo의 모듈 해석이 다르므로 순수 모듈을 Node에서 직접 실행한다.
const source = ts.transpileModule(readFileSync(new URL("../../packages/ui/src/kakaoPlaces.ts", import.meta.url), "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
const { normalizePlaces, searchNearbyPlaces } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`) as {
  normalizePlaces: (docs: unknown[]) => Array<{ id: string; name: string; address: string; roadAddress: string | null; lotAddress: string | null; phone: string | null; category: string; url: string | null }>
  searchNearbyPlaces: (request: (query: string, options: Record<string, unknown>) => Promise<unknown[]>, query: string, center: { lat: number; lng: number }, radius: number) => Promise<Array<{ id: string; distanceKm: number }>>
}

test("장소 검색은 위도·경도와 미터 반경을 전달하고 공공·민간 시설을 ID로 합친다", async () => {
  const calls: Array<{ query: string; options: Record<string, unknown> }> = []
  const items = await searchNearbyPlaces(async (query, options) => {
    calls.push({ query, options })
    return [{ id: "1", place_name: "연수 공공 체육관", x: "126.68", y: "37.41", distance: "20" }, { id: "2", place_name: "민간 헬스장", x: "126.681", y: "37.411", distance: "50" }]
  }, "", { lat: 37.41, lng: 126.68 }, 5)
  assert.deepEqual(calls.map((c) => c.query), ["체육관", "헬스장", "체육센터"])
  assert.ok(calls.every((c) => c.options.x === 126.68 && c.options.y === 37.41 && c.options.radius === 5000 && c.options.sort === "distance"))
  assert.deepEqual(items.map((i) => i.id), ["1", "2"])
  assert.equal(items[0]!.distanceKm, 0.02)
})

test("장소 좌표 누락·범위 밖 값은 임의 좌표로 바꾸지 않고 제외한다", () => {
  const result = normalizePlaces([
    { id: "ok", place_name: "체육관", x: "126.68", y: "37.41", distance: "123", place_url: "http://place.map.kakao.com/123" },
    { id: "empty", place_name: "위치 없음", x: "", y: "" },
    { id: "bad", place_name: "잘못된 좌표", x: "190", y: "95" },
  ])
  assert.equal(result.length, 1)
  assert.equal(result[0]!.url, "https://place.map.kakao.com/123")
})

test("앱 내부 상세에 이름·도로명/지번 주소·전화·분류를 전달하고 누락 값은 비워 둔다", () => {
  const base = { place_name: "체육관", x: "126.68", y: "37.41" }
  const result = normalizePlaces([
    { ...base, id: "123456", address_name: "인천 연수구 연수동 1", road_address_name: "인천 연수구 테스트로 1", phone: "032-123-4567", category_name: "스포츠,레저 > 스포츠시설 > 헬스클럽" },
    { ...base, id: "123457", address_name: "인천 연수구 연수동 2", phone: "" },
  ])
  assert.equal(result[0]!.name, "체육관")
  assert.equal(result[0]!.roadAddress, "인천 연수구 테스트로 1")
  assert.equal(result[0]!.lotAddress, "인천 연수구 연수동 1")
  assert.equal(result[0]!.phone, "032-123-4567")
  assert.equal(result[0]!.category, "스포츠,레저 > 스포츠시설 > 헬스클럽")
  assert.equal(result[1]!.address, "인천 연수구 연수동 2")
  assert.equal(result[1]!.roadAddress, null)
  assert.equal(result[1]!.phone, null)
  assert.equal(result[1]!.url, null, "상세 URL이 없어도 앱 내부 상세를 위한 데이터는 유지")
})

test("체육센터에 딸린 화장실·편의점·매점은 운동 시설 목록에서 제외", async () => {
  const result = await searchNearbyPlaces(async () => [
    { id: "gym", place_name: "공공체육센터", x: "126.68", y: "37.41", category_name: "스포츠,레저 > 스포츠시설" },
    { id: "toilet", place_name: "공공체육센터 화장실", x: "126.68", y: "37.41", category_name: "화장실" },
    { id: "store", place_name: "GS25 체육센터점", x: "126.68", y: "37.41", category_name: "가정,생활 > 편의점 > GS25" },
    { id: "shop", place_name: "대학 체육관매점", x: "126.68", y: "37.41", category_name: "학교부속시설" },
  ], "", { lat: 37.41, lng: 126.68 }, 5)
  assert.deepEqual(result.map((r) => r.id), ["gym"])
})

test("입력한 장소명은 그대로 검색하고 공급자 실패를 빈 목록으로 숨기지 않는다", async () => {
  const queries: string[] = []
  await searchNearbyPlaces(async (q) => { queries.push(q); return [] }, " 송도 배드민턴 ", { lat: 37.41, lng: 126.68 }, 5)
  assert.deepEqual(queries, ["송도 배드민턴"])
  await assert.rejects(searchNearbyPlaces(async () => { throw new Error("공급자 실패") }, "체육관", { lat: 37.41, lng: 126.68 }, 5), /공급자 실패/)
})

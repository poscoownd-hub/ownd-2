import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")

test("민간 장소만 예약 체험 상세로 연결하고 공공은 기존 안내를 사용한다", () => {
  for (const path of ["components/KakaoPlaceSheet.tsx", "components/home/PublicPlaceSheet.tsx", "app/place/[id].tsx"]) {
    const source = read(path)
    assert.match(source, /<PlaceBookingPreview\b/, path)
    assert.match(source, /(?:externalSourceSector|kakaoPlaceSector)\([^)]*\) === "민간"/, path)
    assert.match(source, /key=\{(?:place\.id|listing\.listingId)\}/, "장소를 바꾸거나 재진입하면 선택을 초기화한다")
  }
})

test("외부 예약 체험은 실제 예약·결제·후기 API를 사용하지 않는다", () => {
  for (const path of ["components/PlaceBookingPreview.tsx", "lib/bookingPreview.ts"]) {
    assert.doesNotMatch(read(path), /\bapi\.|\bfetch\(|createBooking|createStoredValue|AsyncStorage/)
  }
})

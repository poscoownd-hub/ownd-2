import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import vm from "node:vm"
import { test } from "node:test"
import { initialPreview, previewReducer } from "../src/lib/bookingPreview.ts"
const require = createRequire(import.meta.url)
const ts = require("typescript")

// 실제 TSX의 렌더 트리를 실행해 통합 상세의 중복과 기존 안내 보존을 검사한다.
const jsx = (type: unknown, props: Record<string, unknown>) => ({ type, props })
const ui = new Proxy({}, { get: (_, key) => key === "useToast" ? () => () => {} : String(key) })
function load(path: string, mocks: Record<string, unknown>) {
  const source = readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require: (key: string) => {
    if (key === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" }
    if (key === "@ownd/ui") return ui
    if (key === "react-native") return { View: "View" }
    if (key === "react") return { useState: (v: unknown) => [v, () => {}], useMemo: (fn: () => unknown) => fn(), useReducer: (_: unknown, date: string, init: (d: string) => unknown) => [init(date), () => {}] }
    if (key === "lucide-react-native") return {}
    if (key in mocks) return mocks[key]
    throw new Error(`Unexpected import ${key}`)
  } })
  return exports as Record<string, (props: Record<string, unknown>) => unknown>
}
function words(node: any): string[] {
  if (node == null || typeof node === "boolean") return []
  if (typeof node === "string" || typeof node === "number") return [String(node)]
  if (Array.isArray(node)) return node.flatMap(words)
  if (typeof node.type === "function") return words(node.type(node.props))
  const p = node.props ?? {}
  if (p.visible === false) return []
  return [...words(p.title), ...words(p.label), ...words(p.header), ...words(p.meta), ...words(p.children), ...words(p.footer)]
}
const listing = { listingId: "ext_qa", name: "통합 테스트 시설", kind: "FACILITY", sportCodes: ["FUTSAL"], source: "ESHARE", connectionLevel: "INFO_ONLY", dataNature: "RESOURCE_LISTING", sourceCategory: "풋살", address: "테스트 도로 1", phone: "000", operatorName: "기관 A", sourceUpdatedAt: null, fetchedAt: "2026-10-25", sportBasis: "기관 분류", location: null, eligibility: { residency: "연수구민", qualification: null, capacity: null, free: null, feeText: null } }
const d = { listing, sourceLabel: "공유누리", freshness: "FRESH", channel: null, dataNotes: ["기관 안내"], nearbyParking: [], relatedPrograms: [] }
const { ExternalPlaceBody } = load("components/ExternalPlaceBody.tsx", {
  "@ownd/core/contract": { sportLabel: () => "풋살" },
  "../lib/format": { dateTimeLabel: () => "확인 시각" },
  "../lib/labels": { CONNECTION_TAG: { INFO_ONLY: { label: "정보만", tone: "gray" } }, FRESHNESS_TAG: { FRESH: { label: "최근 확인", tone: "gray" } }, DATA_NATURE_LABEL: { RESOURCE_LISTING: "공공 목록" } },
  "../lib/externalLink": { externalLinkOf: () => ({ label: "공식 예약", url: "https://example.org" }) },
  "./home/homeJev": { externalSourceSector: () => "공공" },
})

test("통합 본문에는 이름·주소·분류·출처·후기를 다시 출력하지 않는다", () => {
  const text = words(ExternalPlaceBody({ d, integrated: true }))
  for (const duplicated of [listing.name, listing.address, "분류", "출처", "후기"]) assert.equal(text.filter(t => t === duplicated).length, 0, duplicated)
  for (const kept of ["최근 확인", "연수구민", "기관 A", "공공 목록", "기관 안내"]) assert.ok(text.includes(kept), kept)
})

test("기본 종목과 다른 기관 분류는 중복으로 취급하지 않고 보존한다", () => {
  const text = words(ExternalPlaceBody({ d: { ...d, listing: { ...listing, sourceCategory: "주민 체육시설" } }, integrated: true }))
  assert.ok(text.includes("기관 분류"))
  assert.ok(text.includes("주민 체육시설"))
})

test("기존 주차장·강좌용 독립 안내는 이름·주소·후기를 유지한다", () => {
  const text = words(ExternalPlaceBody({ d }))
  for (const kept of [listing.name, listing.address, "후기"]) assert.ok(text.includes(kept), kept)
})

const { PlaceBookingPreview } = load("components/PlaceBookingPreview.tsx", {
  "./DateStrip": { DateStrip: "DateStrip" },
  "../lib/format": { nextDates: () => Array(15).fill("2026-10-26"), monthDay: () => "10월 26일", weekdayLabel: () => "월" },
  "../lib/bookingPreview": { initialPreview, previewReducer },
})
test("하나의 상세에서 장소 이름·주소·출처·후기는 각각 한 번만 표시한다", () => {
  const text = words(PlaceBookingPreview({ name: listing.name, address: listing.address, category: "풋살", source: "공유누리", children: jsx(ExternalPlaceBody, { d, integrated: true }) }))
  for (const single of [listing.name, listing.address, "공유누리", "후기"]) assert.equal(text.filter(t => t === single).length, 1, single)
  assert.ok(!text.includes("평점·후기"))
  assert.ok(!text.includes("장소 안내 · 공식 예약 경로"))
  assert.ok(text.indexOf("시설 이용 안내") < text.indexOf("예약 시간 선택"))
})

test("실제 기관 예약 링크와 전화 동작은 통합 본문에도 남긴다", () => {
  const channel = { name: "기관 예약", cta: { kind: "CALL", label: "전화 문의" }, badges: [] }
  const text = words(ExternalPlaceBody({ d: { ...d, channel }, integrated: true }))
  for (const kept of ["공식 예약", "전화 문의 · 000", "연수구민"]) assert.ok(text.includes(kept), kept)
})

test("카카오 장소도 기본 정보는 한 번만, 대체 지번 주소와 전화는 보존한다", () => {
  const { KakaoPlaceSheet } = load("components/KakaoPlaceSheet.tsx", {
    "./PlaceBookingPreview": { PlaceBookingPreview },
    "./home/homeJev": { kakaoPlaceSector: () => "민간" },
  })
  const place = { id: "qa", name: "카카오 테스트 장소", category: "스포츠 > 풋살장", address: "도로명 A", roadAddress: "도로명 A", lotAddress: "지번 B", phone: "000", distanceKm: 0.5 }
  const text = words(KakaoPlaceSheet({ place, mapConfig: null }))
  for (const single of [place.name, place.category, place.roadAddress, "카카오 장소 정보", "후기"]) assert.equal(text.filter(t => t === single).length, 1, single)
  assert.ok(text.includes(place.lotAddress))
  assert.ok(text.includes(place.phone))
})

const sector = load("components/home/homeJev.ts", { "@ownd/core/contract": { SPORTS: {}, REGIONS: {} } })
function externalEntry(path: string, source: string) {
  const detail = { ...d, listing: { ...listing, source } }
  const result = { data: detail, loading: false, error: null, refreshing: false }
  return load(path, {
    "@ownd/core/contract": { sportLabel: () => "풋살" },
    "expo-router": { router: { canGoBack: () => true }, useLocalSearchParams: () => ({ id: listing.listingId }) },
    "../PlaceBookingPreview": { PlaceBookingPreview },
    "../../components/PlaceBookingPreview": { PlaceBookingPreview },
    "../ExternalPlaceBody": { ExternalPlaceBody },
    "../../components/ExternalPlaceBody": { ExternalPlaceBody },
    "./homeJev": sector,
    "../../components/home/homeJev": sector,
    "../../components/nav": { param: (id: unknown) => id },
    "../../lib/api": { api: {}, errorMessage: () => "", isUnreachable: () => false },
    "../../lib/useApi": { useApi: () => result },
  })
}
for (const path of ["components/home/PublicPlaceSheet.tsx", "app/place/[id].tsx"]) {
  test(`${path}: 공공은 기존 안내, 민간 체육시설업은 예약 UI`, () => {
    for (const source of ["ESHARE", "AGENCY_REGISTRY", "YEONSU_SPORTS_BUSINESS_CSV", "YEONSU_SPORTS_BUSINESS_API"]) {
      const module = externalEntry(path, source)
      const render = module.PublicPlaceSheet ?? module.default
      const text = words(render({ listingId: listing.listingId, mapConfig: null }))
      const privatePlace = source.startsWith("YEONSU_")
      assert.equal(text.includes("예약 시간 선택"), privatePlace, source)
      assert.equal(text.includes("예약 신청 미리보기"), privatePlace, source)
      if (!privatePlace) for (const kept of ["예약 경로", "연수구민", "기관 안내"]) assert.ok(text.includes(kept), kept)
    }
  })
}

test("카카오 공공 장소는 예약 선택 없이 기존 장소 정보와 외부 링크만 표시한다", () => {
  const { KakaoPlaceSheet } = load("components/KakaoPlaceSheet.tsx", {
    "./PlaceBookingPreview": { PlaceBookingPreview }, "./home/homeJev": sector,
  })
  const text = words(KakaoPlaceSheet({ place: { id: "qa_public", name: "연수구국민체육센터", category: "스포츠", roadAddress: "공공 도로", address: "공공 도로", lotAddress: "공공 지번", phone: "000", distanceKm: 1, url: "https://place.map.kakao.com/991002" }, mapConfig: null }))
  assert.ok(!text.includes("예약 시간 선택"))
  assert.ok(!text.includes("예약 신청 미리보기"))
  for (const kept of ["연수구국민체육센터", "공공 도로", "공공 지번", "000"]) assert.ok(text.includes(kept), kept)
})

test("기관 채널 정보가 없어도 시설별 공식 링크는 표시한다", () => {
  const text = words(ExternalPlaceBody({ d }))
  assert.ok(text.includes("공식 예약"))
})

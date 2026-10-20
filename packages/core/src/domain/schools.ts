import type { SchoolFacility } from "../contract/schools.ts"

/** The GitHub reference repository's mock catalog. It does not assert current availability. */
export const SCHOOL_FACILITIES = [
  { id: "1", name: "인천명선초등학교", address: "인천광역시 연수구 컨벤시아대로 42번길 64", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "2", name: "박문여자고등학교", address: "인천광역시 연수구 송도과학로51번길 16", facilities: ["운동장", "다목적강당", "부설주차장", "강당"] },
  { id: "3", name: "인천능허대초등학교", address: "인천광역시 연수구 한진로 12", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "4", name: "인천미송초등학교", address: "인천광역시 연수구 아카데미로 667", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "5", name: "신송초등학교", address: "인천광역시 연수구 신송로 156", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "6", name: "신송중학교", address: "인천광역시 연수구 신송로 154", facilities: ["운동장", "다목적강당", "부설주차장", "농구장"] },
  { id: "7", name: "신송고등학교", address: "인천광역시 연수구 신송로 164", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "8", name: "채드윅송도국제학교", address: "인천광역시 연수구 아트센터대로 97번길 45", facilities: ["운동장", "다목적강당", "부설주차장", "수영장", "대강당", "축구장", "테니스장"] },
  { id: "9", name: "해송초등학교", address: "인천광역시 연수구 해송로 50", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "10", name: "해송중학교", address: "인천광역시 연수구 해송로 60", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "11", name: "해송고등학교", address: "인천광역시 연수구 해송로 70", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "12", name: "인천포스코고등학교", address: "인천광역시 연수구 컨벤시아대로42번길 50", facilities: ["운동장", "다목적강당", "부설주차장", "체육관", "풋살장"] },
  { id: "13", name: "박문중학교", address: "인천광역시 연수구 송도과학로 51번길 10", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "14", name: "연세대학교 국제캠퍼스", address: "인천광역시 연수구 송도과학로 85", facilities: ["대운동장", "스포츠센터", "테니스장", "부설주차장"] },
  { id: "15", name: "인천대학교 송도캠퍼스", address: "인천광역시 연수구 아카데미로 119", facilities: ["축구장", "체육관", "골프연습장", "부설주차장"] },
  { id: "16", name: "연수고등학교", address: "인천광역시 연수구 원인재로 73", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "17", name: "인천여자고등학교", address: "인천광역시 연수구 앵고개로 156", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "101", name: "경기고등학교", address: "서울 강남구 영동대로 643", facilities: ["운동장", "다목적강당", "부설주차장", "야구장"] },
  { id: "102", name: "휘문고등학교", address: "서울 강남구 역삼로 541", facilities: ["운동장", "다목적강당", "부설주차장", "농구장"] },
  { id: "103", name: "중동고등학교", address: "서울 강남구 광평로20길 21", facilities: ["운동장", "다목적강당", "부설주차장", "잔디구장"] },
  { id: "104", name: "청담고등학교", address: "서울 강남구 압구정로 419", facilities: ["운동장", "다목적강당", "부설주차장", "수영장"] },
  { id: "105", name: "압구정고등학교", address: "서울 강남구 압구정로39길 20", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "201", name: "서울고등학교", address: "서울 서초구 효령로 421", facilities: ["운동장", "다목적강당", "부설주차장", "야구장"] },
  { id: "202", name: "상문고등학교", address: "서울 서초구 명달로 45", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "203", name: "서초고등학교", address: "서울 서초구 반포대로 27", facilities: ["운동장", "다목적강당", "부설주차장"] },
  { id: "301", name: "해운대고등학교", address: "부산 해운대구 우동3로 11번길 33", facilities: ["운동장", "다목적강당", "부설주차장", "체육관"] },
  { id: "302", name: "신도고등학교", address: "부산 해운대구 선수촌로 149", facilities: ["운동장", "다목적강당", "부설주차장"] },
] satisfies readonly SchoolFacility[]

/** 시설 요청 분류 예시이며, 해당 학교의 실제 보유·대관 가능 목록은 아니다. */
export const SCHOOL_FACILITY_OPTIONS = [
  ...new Set(SCHOOL_FACILITIES.flatMap((school) => school.facilities)),
  "기타",
]

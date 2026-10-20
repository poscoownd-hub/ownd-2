// 외부 자원의 스포츠 분류(결정론 규칙, 생성형 LLM 없음).
// 세 가지 입력을 다룬다.
//  1) 공유누리 체육시설(분류 010500) — 분류 자체가 근거. 종목은 이름·용도 키워드로만 추정
//  2) 공유누리 교육·강좌(040000) — 운동 강좌만 포함, 일반 교육·문화 강좌 제외
//  3) 공유누리 전체 자원(분류 무관) — 강당·체육관 등 스포츠 이용 가능 공간만 선별
//  4) 연수구 체육시설업 현황 — 법정 업종으로 판정
// 판단이 애매하면 포함하지 않고(false) 이유를 남긴다. 값을 지어내지 않는다.

import { SPORTS } from "../contract/taxonomy.ts"

export interface SportDecision {
  include: boolean
  sportCodes: string[]
  basis: string
}

const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, "").toLowerCase()

/** 텍스트에서 종목 코드 추출(동의어 사전). 긴 동의어 우선, 짧은 동의어가 긴 것의 일부면 건너뜀 */
export function sportsFromText(...texts: Array<string | null | undefined>): string[] {
  const t = norm(texts.filter(Boolean).join(" "))
  if (!t) return []
  const pairs: Array<[string, string]> = []
  for (const [code, spec] of Object.entries(SPORTS)) for (const syn of spec.synonyms) pairs.push([code, norm(syn)])
  pairs.sort((a, b) => b[1].length - a[1].length)
  const found = new Set<string>()
  const consumed: Array<[number, number]> = []
  for (const [code, syn] of pairs) {
    let from = 0
    for (;;) {
      const i = t.indexOf(syn, from)
      if (i < 0) break
      const j = i + syn.length
      if (!consumed.some(([a, b]) => i >= a && j <= b)) {
        found.add(code)
        consumed.push([i, j])
      }
      from = j
    }
  }
  return [...found].sort()
}

// 운동 강좌 판정: 운동 키워드가 있고, 명백한 비운동 키워드가 주제가 아닐 것
const PROGRAM_SPORT_KEYWORDS = [
  "수영", "아쿠아로빅", "요가", "필라테스", "헬스", "체력", "근력", "스트레칭", "에어로빅", "줌바", "라인댄스", "댄스스포츠",
  "탁구", "배드민턴", "테니스", "축구", "풋살", "농구", "배구", "야구", "골프", "볼링", "당구", "클라이밍", "등산", "걷기", "러닝", "달리기",
  "태권도", "검도", "유도", "합기도", "주짓수", "복싱", "무에타이", "체조", "스케이트", "인라인", "롤러", "자전거", "생활체육", "운동", "피트니스",
]
const PROGRAM_NON_SPORT_KEYWORDS = [
  "요리", "제과", "제빵", "바리스타", "미술", "그림", "서예", "캘리", "공예", "도예", "음악", "노래", "통기타", "기타 연주", "피아노", "우쿨렐레", "합창",
  "영어", "중국어", "일본어", "외국어", "한글", "컴퓨터", "코딩", "스마트폰", "엑셀", "자격증", "독서", "글쓰기", "인문", "역사", "명상만",
  "꽃꽂이", "플라워", "뜨개", "바느질", "미싱", "사진", "영상", "연기", "마술", "바둑", "장기",
]
/** "운동"이 들어가도 운동 강좌가 아닌 표현 */
const NON_SPORT_PHRASES = ["사회운동", "환경운동", "운동권", "시민운동"]

export function classifyProgram(name: string, purpose?: string | null): SportDecision {
  const text = norm(`${name} ${purpose ?? ""}`)
  if (NON_SPORT_PHRASES.some((p) => text.includes(norm(p)))) return { include: false, sportCodes: [], basis: "비운동 문맥(사회·환경 운동 등)" }
  const sportHit = PROGRAM_SPORT_KEYWORDS.filter((k) => text.includes(norm(k)))
  const nonHit = PROGRAM_NON_SPORT_KEYWORDS.filter((k) => text.includes(norm(k)))
  if (!sportHit.length) return { include: false, sportCodes: [], basis: nonHit.length ? `일반 교육·문화 강좌(${nonHit[0]})` : "운동 키워드 없음" }
  // 운동 키워드와 비운동 키워드가 함께 있으면 이름(강좌명) 기준으로 다시 본다
  if (nonHit.length) {
    const nameHit = PROGRAM_SPORT_KEYWORDS.some((k) => norm(name).includes(norm(k)))
    const nameNon = PROGRAM_NON_SPORT_KEYWORDS.some((k) => norm(name).includes(norm(k)))
    if (!nameHit || nameNon) return { include: false, sportCodes: [], basis: `판단 보류: 운동·비운동 키워드 혼재(${sportHit[0]}/${nonHit[0]})` }
  }
  const codes = sportsFromText(name, purpose)
  return { include: true, sportCodes: codes, basis: `강좌명·용도 키워드(${sportHit.slice(0, 3).join(", ")})` }
}

// 전체 자원 중 스포츠 이용 가능 공간
const SPACE_SPORT_KEYWORDS = ["체육관", "체육시설", "운동장", "다목적실", "다목적홀", "다목적강당", "강당", "체력단련", "헬스", "수영장", "테니스", "배드민턴", "탁구", "풋살", "족구", "게이트볼", "농구", "배구", "축구", "야구", "골프", "볼링", "클라이밍", "인조잔디", "생활체육"]
const SPACE_EXCLUDE_KEYWORDS = ["회의실", "세미나실", "강의실", "전산실", "스터디", "독서실", "숙박", "객실", "공연장", "전시실", "주차장", "물품", "장비대여만"]

export function classifySpace(name: string, purpose?: string | null, sourceCategory?: string | null): SportDecision {
  if (sourceCategory === "010500") {
    const codes = sportsFromText(name, purpose)
    return { include: true, sportCodes: codes, basis: codes.length ? "공유누리 분류 '체육시설' + 이름 키워드로 종목 추정" : "공유누리 분류 '체육시설'(종목 미상)" }
  }
  const text = norm(`${name} ${purpose ?? ""}`)
  const hit = SPACE_SPORT_KEYWORDS.filter((k) => text.includes(norm(k)))
  if (!hit.length) return { include: false, sportCodes: [], basis: "스포츠 이용 키워드 없음" }
  const nameText = norm(name)
  const excl = SPACE_EXCLUDE_KEYWORDS.filter((k) => nameText.includes(norm(k)))
  const nameSport = SPACE_SPORT_KEYWORDS.some((k) => nameText.includes(norm(k)))
  if (excl.length && !nameSport) return { include: false, sportCodes: [], basis: `스포츠 외 공간(${excl[0]})` }
  // "강당"만 있는 경우는 스포츠 이용 가능 '추정'이다. 그 사실을 근거에 남긴다
  const onlyHall = hit.every((k) => k === "강당")
  const codes = sportsFromText(name, purpose)
  return {
    include: true,
    sportCodes: codes.length ? codes : ["MULTI_SPORTS"],
    basis: onlyHall ? "추정: 강당(실내 운동 이용 가능 여부는 기관 확인 필요)" : `이름·용도 키워드(${hit.slice(0, 3).join(", ")})`,
  }
}

/**
 * 체육시설업 업종(「체육시설의 설치·이용에 관한 법률」 업종명) → 종목.
 * 등록 현황은 연간 신고 상태일 뿐 현재 영업·빈자리 여부가 아니다.
 */
const BUSINESS_TYPE_SPORTS: Array<[RegExp, string[], string]> = [
  [/골프연습장|골프장/, ["GOLF"], "업종: 골프"],
  [/체력단련장/, ["GYM"], "업종: 체력단련장"],
  [/수영장/, ["SWIMMING"], "업종: 수영장"],
  [/당구장/, ["BILLIARDS"], "업종: 당구장"],
  [/볼링장/, ["BOWLING"], "업종: 볼링장"],
  [/빙상장|롤러/, ["SKATING"], "업종: 빙상장"],
  [/무도학원|무도장/, ["DANCE"], "업종: 무도학원·무도장"],
  [/인공암벽|암벽/, ["CLIMBING"], "업종: 인공암벽장"],
  [/종합체육시설/, ["MULTI_SPORTS"], "업종: 종합체육시설"],
  [/테니스/, ["TENNIS"], "업종: 테니스장"],
]
export function classifyBusiness(businessType: string, businessName: string): SportDecision {
  const t = businessType.replace(/\s+/g, "")
  if (!t) return { include: false, sportCodes: [], basis: "업종 누락" }
  // 체육도장업·체육교습업·가상체험 체육시설업은 업종만으로 종목을 알 수 없어 상호 키워드로 추정한다
  if (/체육도장|체육교습|가상체험/.test(t)) {
    const codes = sportsFromText(businessName)
    const fallback = /체육도장/.test(t) ? ["MARTIAL_ARTS"] : []
    const sports = codes.length ? codes : fallback
    return { include: true, sportCodes: sports, basis: codes.length ? `업종 ${businessType} + 상호 키워드로 종목 추정` : `업종 ${businessType}(종목 ${sports.length ? "무도로 추정" : "미상"})` }
  }
  for (const [re, codes, basis] of BUSINESS_TYPE_SPORTS) if (re.test(t)) return { include: true, sportCodes: codes, basis }
  if (/체육|스포츠|경기장|승마|요트|썰매|스키|자동차경주/.test(t)) return { include: true, sportCodes: sportsFromText(businessName), basis: `업종 ${businessType}(종목 분류 사전 밖)` }
  return { include: false, sportCodes: [], basis: `체육시설업이 아닌 업종(${businessType})` }
}

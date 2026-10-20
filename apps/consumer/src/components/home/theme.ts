// 홈 화면 전용 색상. 글꼴은 공통 @ownd/ui 토큰을 사용한다.
export const home = {
  paper: "#F5F7FC",
  white: "#FFFFFF",
  cobalt: "#1B3BE8", // 검색창 주색(가장 강렬한 색은 검색창에만)
  cobaltDeep: "#0F27B8",
  cobaltSoft: "#DCE3FF",
  ink: "#0A1440",
  inkSoft: "#4A5378",
  line: "#C9D1EE",
} as const

/** 홈을 포함해 모든 화면에서 공유하는 기본 서체 */
export const displayFont = "NoonnuBasicGothicRegular"
export const condensedFont = displayFont

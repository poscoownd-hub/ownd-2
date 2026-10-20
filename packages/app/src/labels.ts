// 두 앱 공용 표시 라벨(서버 코드값 → 한국어/이모지). 상태 태그(색 포함)는 @ownd/ui *_STATUS_TAG.
export const SPORT_EMOJI: Record<string, string> = {
  TENNIS: "🎾",
  FUTSAL: "⚽",
  CLIMBING: "🧗",
  SWIMMING: "🏊",
  BADMINTON: "🏸",
  GOLF: "⛳",
  GYM: "🏋️",
  BASKETBALL: "🏀",
  RUNNING: "🏃",
  SOCCER: "⚽",
  TABLE_TENNIS: "🏓",
  VOLLEYBALL: "🏐",
  BASEBALL: "⚾",
  MARTIAL_ARTS: "🥋",
  FITNESS_CLASS: "🧘",
  DANCE: "💃",
  BILLIARDS: "🎱",
  BOWLING: "🎳",
  SKATING: "⛸️",
  MULTI_SPORTS: "🏟️",
}
/** 시설 페이지 이모지 = 첫 종목 이모지 */
export function sportEmoji(sports: string[] | string | undefined | null): string {
  const code = Array.isArray(sports) ? sports[0] : sports
  return (code && SPORT_EMOJI[code]) || "🏟️"
}

/** 조건 중요도 */
export const PRIORITY_LABEL: Record<"LOW" | "MEDIUM" | "HIGH", string> = { LOW: "약하게", MEDIUM: "보통", HIGH: "가장 중요" }

// 두 앱 공용 표시 형식.

/** "방금 전" · "3분 전" · "2시간 전" · "3일 전" · "10월 2일"(시설 시간대 기준 날짜) */
export function ago(iso: string, tz = "Asia/Seoul"): string {
  const min = Math.floor((Date.now() - new Date(iso).getTime()) / 60000)
  if (min < 1) return "방금 전"
  if (min < 60) return `${min}분 전`
  const h = Math.floor(min / 60)
  if (h < 24) return `${h}시간 전`
  const d = Math.floor(h / 24)
  if (d < 7) return `${d}일 전`
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "numeric", day: "numeric" }).formatToParts(new Date(iso))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  return `${get("month")}월 ${get("day")}일`
}

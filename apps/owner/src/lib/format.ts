// 화면 표시 도우미. 시각은 시설 시간대 기준으로만 "보여준다"(서버 저장은 UTC, 규칙 계산은 서버).
import type { MetricValue, Money } from "@ownd/core/contract"

export const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"] as const
const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

const cache = new Map<string, Intl.DateTimeFormat>()
function dtf(tz: string): Intl.DateTimeFormat {
  let f = cache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short" })
    cache.set(tz, f)
  }
  return f
}

interface LocalParts {
  date: string // YYYY-MM-DD
  time: string // HH:MM
  weekday: number
}
export function localParts(at: string | Date, tz: string): LocalParts {
  const parts: Record<string, string> = {}
  for (const p of dtf(tz).formatToParts(typeof at === "string" ? new Date(at) : at)) parts[p.type] = p.value
  const hour = Number(parts.hour) % 24
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${String(hour).padStart(2, "0")}:${parts.minute}`, weekday: WEEKDAY_INDEX[parts.weekday] ?? 0 }
}
export const localTime = (iso: string, tz: string) => localParts(iso, tz).time
export const todayIn = (tz: string) => localParts(new Date(), tz).date

/** "YYYY-MM-DD" ± n일 (달력 계산만, 시간대 무관) */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}
/** "10월 3일 토요일" */
export function longDate(date: string): string {
  const [, m, d] = date.split("-").map(Number)
  return `${m}월 ${d}일 ${WEEKDAY[weekdayOf(date)]}요일`
}
/** "10.3 토" (날짜 칩) */
export function chipDate(date: string): string {
  const [, m, d] = date.split("-").map(Number)
  return `${m}.${d} ${WEEKDAY[weekdayOf(date)]}`
}
/** "10.3 (토)" */
export function shortDate(date: string): string {
  const [, m, d] = date.split("-").map(Number)
  return `${m}.${d} (${WEEKDAY[weekdayOf(date)]})`
}
/** "10.3 (토) 21:00 – 22:00" */
export function slotRange(startsAt: string, endsAt: string, tz: string): string {
  const a = localParts(startsAt, tz)
  return `${shortDate(a.date)} ${a.time} – ${localTime(endsAt, tz)}`
}
/** "10.3 (토) 21:00" */
export function dateTime(iso: string, tz: string): string {
  const a = localParts(iso, tz)
  return `${shortDate(a.date)} ${a.time}`
}

export const num = (n: number) => n.toLocaleString("ko-KR")
export const won = (m: Money | number | null | undefined) => (m === null || m === undefined ? "–" : `₩${num(typeof m === "number" ? m : m.amount)}`)

/** 지표 표시: 데이터 부족이면 null(Metric 블록이 "데이터 부족"을 쓴다). 숫자를 추정하지 않는다 */
export function metricValue(m: MetricValue | undefined, kind: "count" | "percent" | "money" | "avg"): { value: string | null; unit?: string } {
  if (!m || m.insufficient || m.value === null) return { value: null }
  if (kind === "percent") return { value: (m.value * 100).toFixed(m.value * 100 >= 10 ? 0 : 1), unit: "%" }
  if (kind === "money") return { value: num(m.value), unit: "원" }
  if (kind === "avg") return { value: m.value.toFixed(2) }
  return { value: num(m.value), unit: "건" }
}
/** 지표 캡션: 분자/분모 + 분모 이름(서버가 준 값만). 표본 부족이면 서버 note를 덧붙인다 */
export function metricCaption(m: MetricValue | undefined, unit = ""): string {
  if (!m) return ""
  if (m.denominator === undefined) return m.note ?? m.denominatorLabel ?? ""
  const base = `${num(m.numerator ?? 0)}${unit} / ${num(m.denominator)}${unit} · ${m.denominatorLabel ?? ""}`
  return m.insufficient && m.note ? `${base} · ${m.note}` : base
}

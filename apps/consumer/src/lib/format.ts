// 화면 표시용 포맷터. 금액·시각의 "값"은 서버가 준 것을 그대로 쓰고, 여기서는 모양만 바꾼다.
import type { IsoUtc, LocalDate, Money } from "@ownd/core/contract"
import { DEFAULT_TIMEZONE } from "@ownd/core/contract"

export { ago } from "@ownd/app"

export function money(m: Money | number | null | undefined): string {
  if (m === null || m === undefined) return "—"
  const amount = typeof m === "number" ? m : m.amount
  return `₩${amount.toLocaleString("ko-KR")}`
}

/** UTC 시각 → 시설 시간대 기준 현지 날짜 YYYY-MM-DD */
export function localDateOf(iso: IsoUtc | Date, tz = DEFAULT_TIMEZONE): LocalDate {
  const d = typeof iso === "string" ? new Date(iso) : iso
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00"
  return `${get("year")}-${get("month")}-${get("day")}`
}

/** UTC 시각 → 현지 "HH:MM" */
export function timeHM(iso: IsoUtc, tz = DEFAULT_TIMEZONE): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00"
  return `${get("hour").replace(/^24$/, "00")}:${get("minute")}`
}

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"]

export function weekdayOf(localDate: LocalDate): number {
  const [y, m, d] = localDate.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}
export function weekdayLabel(localDate: LocalDate): string {
  return WEEKDAYS[weekdayOf(localDate)]
}

function addDays(localDate: LocalDate, n: number): LocalDate {
  const [y, m, d] = localDate.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10)
}

function todayLocal(tz = DEFAULT_TIMEZONE): LocalDate {
  return localDateOf(new Date(), tz)
}

export function nextDates(tz = DEFAULT_TIMEZONE, n = 7): LocalDate[] {
  const today = todayLocal(tz)
  return Array.from({ length: n }, (_, i) => addDays(today, i))
}

/** "10월 12일" */
export function monthDay(localDate: LocalDate): string {
  const [, m, d] = localDate.split("-").map(Number)
  return `${m}월 ${d}일`
}

/** "10월 12일 (월)" */
export function dateLabel(iso: IsoUtc, tz = DEFAULT_TIMEZONE): string {
  const ld = localDateOf(iso, tz)
  return `${monthDay(ld)} (${weekdayLabel(ld)})`
}

/** "오늘" / "내일" / "10월 14일" */
export function relDay(iso: IsoUtc, tz = DEFAULT_TIMEZONE): string {
  const ld = localDateOf(iso, tz)
  const today = todayLocal(tz)
  if (ld === today) return "오늘"
  if (ld === addDays(today, 1)) return "내일"
  return monthDay(ld)
}

export function durationLabel(startsAt: IsoUtc, endsAt: IsoUtc): string {
  const min = Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 60000)
  if (min % 60 === 0) return `${min / 60}시간`
  if (min < 60) return `${min}분`
  return `${Math.floor(min / 60)}시간 ${min % 60}분`
}

export function dateTimeLabel(iso: IsoUtc, tz = DEFAULT_TIMEZONE): string {
  return `${dateLabel(iso, tz)} ${timeHM(iso, tz)}`
}

/** 남은 시간 "9:41" (화면 표시용 카운트다운. 만료 판정은 서버) */
export function remaining(ms: number): string {
  if (ms <= 0) return "0:00"
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`
}

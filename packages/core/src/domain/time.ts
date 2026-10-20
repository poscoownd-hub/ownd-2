// 시간 규칙: 저장은 UTC ISO, 화면·집계 날짜는 시설 시간대(IANA)의 현지 날짜(LocalDate).
// 외부 라이브러리 없이 Intl만 사용한다(브라우저·Node 공통).

import type { IsoUtc, LocalDate } from "../contract/entities.ts"

const dtfCache = new Map<string, Intl.DateTimeFormat>()
function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    })
    dtfCache.set(tz, f)
  }
  return f
}

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

export interface LocalParts {
  date: LocalDate // YYYY-MM-DD
  time: string // HH:MM
  hour: number
  minute: number
  weekday: number // 0=일 … 6=토
}

/** UTC 시각 → 시설 시간대의 현지 날짜·시각 */
export function toLocalParts(at: IsoUtc | Date, tz: string): LocalParts {
  const d = typeof at === "string" ? new Date(at) : at
  const parts: Record<string, string> = {}
  for (const p of dtf(tz).formatToParts(d)) parts[p.type] = p.value
  const hour = Number(parts.hour) % 24
  const minute = Number(parts.minute)
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
    hour,
    minute,
    weekday: WEEKDAY_INDEX[parts.weekday] ?? 0,
  }
}

export function toLocalDate(at: IsoUtc | Date, tz: string): LocalDate {
  return toLocalParts(at, tz).date
}

/** 해당 시각에서 시간대의 UTC 오프셋(분) */
export function tzOffsetMinutes(tz: string, at: Date): number {
  const p = toLocalParts(at, tz)
  const [y, m, d] = p.date.split("-").map(Number)
  const sec = at.getUTCSeconds()
  const asUtc = Date.UTC(y, m - 1, d, p.hour, p.minute, sec)
  return Math.round((asUtc - (at.getTime() - at.getUTCMilliseconds())) / 60000)
}

/** 현지 날짜 + 현지 시각("HH:MM", "24:00" 허용) → UTC ISO */
export function localToUtc(date: LocalDate, time: string, tz: string): IsoUtc {
  const [y, m, d] = date.split("-").map(Number)
  const [hh, mm] = time.split(":").map(Number)
  const naive = Date.UTC(y, m - 1, d, hh, mm)
  let off = tzOffsetMinutes(tz, new Date(naive))
  let utc = naive - off * 60000
  const off2 = tzOffsetMinutes(tz, new Date(utc))
  if (off2 !== off) {
    off = off2
    utc = naive - off * 60000
  }
  return new Date(utc).toISOString()
}

export function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

export function isLocalDate(s: unknown): s is LocalDate {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function isLocalTime(s: unknown): s is string {
  if (typeof s !== "string" || !/^\d{2}:\d{2}$/.test(s)) return false
  const [h, m] = s.split(":").map(Number)
  return (h >= 0 && h <= 23 && m >= 0 && m <= 59) || (h === 24 && m === 0)
}

export function addDays(date: LocalDate, n: number): LocalDate {
  const [y, m, d] = date.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + n))
  return dt.toISOString().slice(0, 10)
}

/** b - a (일) */
export function diffDays(a: LocalDate, b: LocalDate): number {
  const ta = Date.parse(`${a}T00:00:00Z`)
  const tb = Date.parse(`${b}T00:00:00Z`)
  return Math.round((tb - ta) / 86400000)
}

export function weekdayOf(date: LocalDate): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay()
}

export function dateRange(from: LocalDate, to: LocalDate): LocalDate[] {
  const out: LocalDate[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

/** "HH:MM" → 분 */
export function timeToMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number)
  return h * 60 + m
}
export function minutesToTime(min: number): string {
  return `${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`
}

export function minutesBetween(a: IsoUtc, b: IsoUtc): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 60000)
}

/** 현지 날짜 하루의 [시작, 끝) UTC 구간 */
export function localDayBoundsUtc(date: LocalDate, tz: string): { from: IsoUtc; to: IsoUtc } {
  return { from: localToUtc(date, "00:00", tz), to: localToUtc(addDays(date, 1), "00:00", tz) }
}

export const WEEKDAY_LABELS = ["일", "월", "화", "수", "목", "금", "토"] as const

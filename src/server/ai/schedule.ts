// Office hours of an agent: the AI may answer always, only outside office hours
// (the team answers during them) or only during them. Times are in the owner's
// time zone (Settings), days 0 = Sunday … 6 = Saturday.

export type Schedule = {
  mode: "always" | "outside" | "inside"
  days: number[]
  start: string
  end: string
}

export const DEFAULT_SCHEDULE: Schedule = { mode: "always", days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00" }

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function cleanSchedule(raw: unknown): Schedule {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Schedule>
  const mode = r.mode === "outside" || r.mode === "inside" ? r.mode : "always"
  const days = Array.isArray(r.days) ? [...new Set(r.days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : DEFAULT_SCHEDULE.days
  return {
    mode,
    days,
    start: typeof r.start === "string" && TIME.test(r.start) ? r.start : DEFAULT_SCHEDULE.start,
    end: typeof r.end === "string" && TIME.test(r.end) ? r.end : DEFAULT_SCHEDULE.end,
  }
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

/** Whether `now` falls in office hours, in that time zone. A shift past midnight belongs to the day it starts. */
export function inOfficeHours(s: Schedule, now: Date, timeZone: string): boolean {
  let parts: Intl.DateTimeFormatPart[]
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now)
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now)
  }
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"))
  const m = Number(get("hour")) * 60 + Number(get("minute"))
  const start = minutes(s.start)
  const end = minutes(s.end)
  if (start === end) return s.days.includes(day)
  if (start < end) return s.days.includes(day) && m >= start && m < end
  // overnight: from start today until end tomorrow
  return (s.days.includes(day) && m >= start) || (s.days.includes((day + 6) % 7) && m < end)
}

/** Whether the AI may answer now under this schedule. */
export function aiActiveNow(s: Schedule, now: Date, timeZone: string): boolean {
  if (s.mode === "always") return true
  const inside = inOfficeHours(s, now, timeZone)
  return s.mode === "inside" ? inside : !inside
}

/** Lays a year of commits out as 52 weeks of 7 days, ending today. */
export interface SkylineDay {
  week: number;
  /** 0 is Sunday. */
  day: number;
  count: number;
  /** 0 for nothing, 1 to 4 by how busy it was next to the person's own busiest day. */
  level: number;
  /** 0 to 1. */
  height: number;
}

export const WEEKS = 52;

export function skyline(days: Record<string, number> | null, today = new Date()): SkylineDay[] {
  const out: SkylineDay[] = [];
  const last = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const weekday = new Date(last).getUTCDay();
  // A very busy day shouldn't flatten the rest, so the scale tops out at the 95th percentile.
  const counts = Object.values(days ?? {})
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  const top = counts[Math.min(counts.length - 1, Math.floor(counts.length * 0.95))] ?? 1;
  for (let week = 0; week < WEEKS; week++) {
    for (let day = 0; day < 7; day++) {
      const offset = (WEEKS - 1 - week) * 7 + (weekday - day);
      const key = new Date(last - offset * 86_400_000).toISOString().slice(0, 10);
      const count = offset < 0 ? 0 : (days?.[key] ?? 0);
      const height = count ? Math.min(1, count / top) ** 0.7 : 0;
      out.push({ week, day, count, level: count ? Math.min(4, 1 + Math.floor(height * 3.99)) : 0, height });
    }
  }
  return out;
}

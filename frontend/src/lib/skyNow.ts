/** Turns a weather report into the sky the Weather page should show. */
import type { WeatherData } from "../store/types";

export type SkyLook = "clear" | "overcast" | "sunset" | "rain" | "storm" | "snow" | "night";

export interface SkyNow {
  look: SkyLook;
  /** Share of the sky covered by cloud, 0 to 1, or null when it isn't known. */
  cover: number | null;
  /** Rain, snow or cloud after dark: the same sky, dimmed. */
  dark: boolean;
}

const TWILIGHT_MINUTES = 50;
const WET: Record<string, SkyLook> = { storm: "storm", rain: "rain", drizzle: "rain", snow: "snow", fog: "overcast", cloud: "overcast" };

/** Minutes past midnight in "2026-12-24T17:54". These are already in the place's own time. */
function minutes(time: string | null | undefined): number | null {
  const match = /T(\d\d):(\d\d)/.exec(time ?? "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

export function skyNow({ current, daily, hourly }: Pick<WeatherData, "current" | "daily" | "hourly">): SkyNow {
  const percent = hourly?.[0]?.cloud_cover;
  const cover = percent == null ? null : percent / 100;
  const wet = WET[current.icon];
  if (wet) return { look: wet, cover, dark: !current.is_day };
  const now = minutes(current.time);
  const near = [daily[0]?.sunrise, daily[0]?.sunset].some((t) => {
    const at = minutes(t);
    return now !== null && at !== null && Math.abs(now - at) <= TWILIGHT_MINUTES;
  });
  return { look: near ? "sunset" : current.is_day ? "clear" : "night", cover, dark: false };
}

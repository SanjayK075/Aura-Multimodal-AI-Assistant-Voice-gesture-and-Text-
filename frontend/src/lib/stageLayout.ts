/** Where a page's content sits, and so where its 3D scene should put its subject. Pure, so it can be tested. */
import type { PageId } from "./router";

/** At this width and above, content sits in a column beside the scene. Below it, the scene is on top. */
export const WIDE = 1100;

export type Side = "left" | "right" | "none";

const SIDE: Record<PageId, Side> = {
  home: "left",
  command: "none",
  agent: "left",
  weather: "left",
  earth: "left",
  satellites: "left",
  map: "right",
  news: "right",
  github: "left",
  memory: "right",
};

export function columnSide(page: PageId): Side {
  return SIDE[page];
}

/** Width of the content column in pixels; 0 when the page has none. */
export function columnWidth(page: PageId, width: number): number {
  if (width < WIDE || SIDE[page] === "none") return 0;
  const [share, least, most] = page === "map" || page === "earth" ? [0.27, 340, 420] : page === "agent" ? [0.46, 500, 760] : [0.42, 470, 700];
  return Math.round(Math.min(most, Math.max(least, share * width)));
}

/** Home also lists the pages down its right edge. */
const HOME_LIST = 210;

/** How far to move the subject from the middle of the window, as fractions of its width and height. */
export function stageShift(page: PageId, width: number): { x: number; y: number } {
  if (width < WIDE) return { x: 0, y: page === "command" ? 0.1 : 0.24 };
  if (page === "command") return { x: 0, y: 0.13 };
  const column = columnWidth(page, width) - (page === "home" ? HOME_LIST : 0);
  return { x: ((SIDE[page] === "left" ? 1 : -1) * column) / 2 / width, y: page === "satellites" ? -0.03 : 0.03 };
}

/** On Street Map, how long the city scene takes to dive before the real map fades in. */
export const DIVE_MS = 1400;

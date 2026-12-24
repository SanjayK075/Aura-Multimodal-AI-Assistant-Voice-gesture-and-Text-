/**
 * What the 3D scenes read while they draw.
 *
 * Pages and services write here; scenes look at it every frame. It sits outside
 * React because nothing on the page needs to re-render when it changes.
 */
import type { HandPose } from "../lib/handPose";
import type { SkyNow } from "../lib/skyNow";
import type { AgentRun } from "../store/types";

export interface Paper {
  edition: string;
  headlines: { title: string; source: string }[];
}

export interface Feed {
  /** The hand in front of the camera, and when it was last seen. */
  hand: { pose: HandPose; at: number } | null;
  /** When a word was last heard or spoken. Aura's voice jumps on each one. */
  wordAt: number;
  /** The task shown on the Agent page. */
  run: AgentRun | null;
  sky: SkyNow | null;
  paper: Paper | null;
  /** Commits by day ("2026-12-24" -> 3) for the person on the GitHub page. */
  commits: Record<string, number> | null;
  /** Ids of the saved memories, and the one being pointed at. */
  memories: number[];
  memoryHover: number | null;
  /** When the street map finished loading, so the city can dive into it. */
  mapReadyAt: number | null;
  /** Something solid is in front of the whole scene, so it needn't be drawn. */
  covered: boolean;
}

const EMPTY: Feed = {
  hand: null,
  wordAt: -Infinity,
  run: null,
  sky: null,
  paper: null,
  commits: null,
  memories: [],
  memoryHover: null,
  mapReadyAt: null,
  covered: false,
};

export const feed = {
  ...EMPTY,
  /** Goes up with every change, so a scene that is standing still knows to draw again. */
  revision: 0,
  set(patch: Partial<Feed>): void {
    Object.assign(this, patch);
    this.revision += 1;
  },
};

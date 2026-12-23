/** How often the globe redraws, and how sharply. Pure, so it can be tested. */

/** Drawing resolutions to step down through on a computer that can't keep up. */
export const SHARPNESS = [1.5, 1.15, 0.85, 0.65];

/** Frames a second: smooth while something moves, gentle while the Earth only drifts. */
export function targetFps({ moving, camera }: { moving: boolean; camera: boolean }): number {
  if (camera) return moving ? 30 : 20; // hand tracking needs the graphics chip more
  return moving ? 60 : 30;
}

/** Watches the gaps between screen refreshes and says when to draw less sharply. */
export class SharpnessGovernor {
  level = 0;
  private gaps: number[] = [];

  /** Feed the time since the last refresh. Returns true when the level just dropped. */
  add(gapMs: number): boolean {
    if (gapMs > 400) {
      this.gaps = []; // the tab was hidden or the page was loading, which says nothing about speed
      return false;
    }
    this.gaps.push(gapMs);
    if (this.gaps.length < 60) return false;
    const average = this.gaps.reduce((sum, gap) => sum + gap, 0) / this.gaps.length;
    this.gaps = [];
    if (average <= 28 || this.level >= SHARPNESS.length - 1) return false;
    this.level += 1;
    return true;
  }
}

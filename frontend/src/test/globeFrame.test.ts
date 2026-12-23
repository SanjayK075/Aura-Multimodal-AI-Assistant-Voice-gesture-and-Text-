/** Where pages put the globe on wide screens. */
import { describe, expect, it } from "vitest";

import { pixelsPerUnit } from "../lib/globeControl";
import { frameLayout } from "../lib/useGlobeLayout";

const WINDOWS = [
  { width: 1920, height: 870 },
  { width: 1366, height: 650 },
  { width: 1200, height: 900 },
];

describe("frameLayout", () => {
  it("centres the globe at the asked fraction of the window", () => {
    for (const { width, height } of WINDOWS) {
      const layout = frameLayout({ centre: 0.8, height: 0.47, width: 0.2 }, width, height);
      expect(width / 2 + layout.x * pixelsPerUnit(width, height)).toBeCloseTo(width * 0.8);
    }
  });

  it("never grows past either limit", () => {
    for (const { width, height } of WINDOWS) {
      const radius = frameLayout({ centre: 0.8, height: 0.47, width: 0.2 }, width, height).scale * pixelsPerUnit(width, height);
      expect(radius).toBeLessThanOrEqual(height * 0.47 + 0.01);
      expect(radius).toBeLessThanOrEqual(width * 0.2 + 0.01);
    }
  });

  it("stays between the space kept clear above and below", () => {
    for (const { width, height } of WINDOWS) {
      const unit = pixelsPerUnit(width, height);
      const layout = frameLayout({ centre: 0.5, height: 0.48, width: 0.16, above: 70, below: 330 }, width, height);
      const middle = height / 2 - layout.y * unit;
      expect(middle - layout.scale * unit).toBeGreaterThanOrEqual(70);
      expect(middle + layout.scale * unit).toBeLessThanOrEqual(height - 330);
    }
  });
});

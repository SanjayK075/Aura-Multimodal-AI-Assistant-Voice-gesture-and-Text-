import { useEffect, useState } from "react";

import { useEarthLayers, type EarthLayers } from "../store/earthLayers";
import { DEFAULT_LAYOUT, globeControl, pixelsPerUnit, type GlobeLayout } from "./globeControl";

/** At this width and above, pages put the globe beside their content instead of behind it. */
export const WIDE = 1100;

/** A place for the globe on wide screens, as fractions of the window. */
export interface GlobeFrame {
  /** Centre, measured from the left edge. */
  centre: number;
  /** Largest radius, as a fraction of the window's height and of its width. The smaller one wins. */
  height: number;
  width: number;
  /** Pixels to keep clear above and below. The globe is centred in what is left. */
  above?: number;
  below?: number;
}

/** Turns a frame into scene units for a window of this size. */
export function frameLayout(frame: GlobeFrame, width: number, height: number): GlobeLayout {
  const unit = pixelsPerUnit(width, height);
  const { above = 0, below = 0 } = frame;
  const room = Math.max(160, height - above - below);
  return {
    x: ((frame.centre - 0.5) * width) / unit,
    y: (below - above) / 2 / unit,
    scale: Math.min(frame.height * room, frame.width * width) / unit,
  };
}

function useWindowSize(): { width: number; height: number } {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const update = () => setSize(read());
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return size;
}

/**
 * Set where the globe sits while a page is open, and what layers it draws.
 * On leaving, everything goes back to normal. `frame` puts the globe
 * beside the page's content on wide windows; on narrow ones it stays centred.
 */
export function useGlobeStage(
  layout: Partial<GlobeLayout> & { frame?: GlobeFrame },
  layers: Partial<Omit<EarthLayers, "set" | "clear">> = {},
  drift = 0.05,
): void {
  const { frame, ...place } = layout;
  const { width, height } = useWindowSize();
  const target = frame && width >= WIDE ? frameLayout(frame, width, height) : { ...DEFAULT_LAYOUT, ...place };
  const key = JSON.stringify([target, drift]);
  useEffect(() => {
    globeControl.setLayout(target);
    globeControl.drift = drift;
    return () => {
      globeControl.setLayout({});
      globeControl.drift = 0.05;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const layerKey = JSON.stringify(Object.keys(layers));
  useEffect(() => {
    useEarthLayers.getState().set(layers);
    return () => useEarthLayers.getState().clear();
    // Layers with large payloads (quakes, satellites) are set by their pages; only the flags matter here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layerKey]);
}

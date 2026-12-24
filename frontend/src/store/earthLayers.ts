/** What Earth Watch draws besides the planet itself. */
import { create } from "zustand";

export interface EarthLayers {
  clouds: boolean;
  /** Light it from where the Sun really is. Off means evenly lit all over. */
  terminator: boolean;
  /** Thin rings around the planet. */
  rings: boolean;
  set(patch: Partial<Omit<EarthLayers, "set">>): void;
}

export const useEarthLayers = create<EarthLayers>()((set) => ({
  clouds: true,
  terminator: true,
  rings: false,
  set: (patch) => set(patch),
}));

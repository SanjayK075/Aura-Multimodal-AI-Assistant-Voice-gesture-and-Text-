/**
 * Satellite positions computed in the browser.
 *
 * The backend sends each satellite's orbital elements (CelesTrak OMM records).
 * SGP4, the standard orbit model, turns those into a position at any moment,
 * so satellites keep moving on the globe every frame without another request.
 */
import {
  degreesLat,
  degreesLong,
  degreesToRadians,
  ecfToLookAngles,
  eciToEcf,
  eciToGeodetic,
  gstime,
  json2satrec,
  propagate,
  type OMMJsonObject,
  type SatRec,
} from "satellite.js";

export interface OrbitElements {
  OBJECT_NAME: string;
  NORAD_CAT_ID: number | string;
  [field: string]: unknown;
}

export interface Tracked {
  name: string;
  id: string;
  satrec: SatRec;
}

export interface SatPosition {
  name: string;
  id: string;
  lat: number;
  lon: number;
  altKm: number;
}

/** Build propagators for every element set that parses. Bad records are skipped. */
export function buildTracked(elements: OrbitElements[]): Tracked[] {
  const out: Tracked[] = [];
  for (const record of elements) {
    try {
      const fields = { ...record } as Record<string, unknown>;
      if (typeof fields.EPOCH === "string" && !fields.EPOCH.includes(".")) fields.EPOCH += ".000000";
      const satrec = json2satrec(fields as unknown as OMMJsonObject);
      out.push({ name: String(record.OBJECT_NAME), id: String(record.NORAD_CAT_ID), satrec });
    } catch {
      // A malformed record shouldn't stop the others.
    }
  }
  return out;
}

export function positionAt(tracked: Tracked, date: Date): SatPosition | null {
  const state = propagate(tracked.satrec, date);
  if (!state || typeof state.position === "boolean" || !state.position) return null;
  const geodetic = eciToGeodetic(state.position, gstime(date));
  const lat = degreesLat(geodetic.latitude);
  const lon = degreesLong(geodetic.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { name: tracked.name, id: tracked.id, lat, lon, altKm: geodetic.height };
}

export interface LookAngle {
  /** Degrees clockwise from north. */
  azimuth: number;
  /** Degrees above the horizon; negative when it is below. */
  elevation: number;
}

/** Where to look in the sky for a satellite, from a place on the ground. */
export function lookAngle(tracked: Tracked, from: { lat: number; lon: number }, date: Date): LookAngle | null {
  const state = propagate(tracked.satrec, date);
  if (!state || typeof state.position === "boolean" || !state.position) return null;
  const observer = { latitude: degreesToRadians(from.lat), longitude: degreesToRadians(from.lon), height: 0 };
  const { azimuth, elevation } = ecfToLookAngles(observer, eciToEcf(state.position, gstime(date)));
  const look = { azimuth: (azimuth * 180) / Math.PI, elevation: (elevation * 180) / Math.PI };
  return Number.isFinite(look.elevation) ? look : null;
}

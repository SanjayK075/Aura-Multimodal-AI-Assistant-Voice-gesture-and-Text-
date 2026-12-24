/**
 * Works out how a hand is being held from the 21 points the camera tracks, so the
 * 3D hand on Home can copy it. Pure, so it can be tested without a camera.
 */
export interface Point {
  x: number;
  y: number;
  z?: number;
}

export interface HandPose {
  /** Index, middle, ring and little finger: 0 straight, 1 fully curled. */
  curl: [number, number, number, number];
  /** 0 with the thumb held out, 1 when it touches the index finger. */
  thumb: number;
  /** Lean, turn and tilt in radians, as seen in a mirror. */
  roll: number;
  yaw: number;
  pitch: number;
  /** Which side the thumb is on, as seen in a mirror. Null when the hand is edge-on and it can't be told. */
  thumbSide: "left" | "right" | null;
  /** Middle of the palm in the picture: -1 to 1 across (mirrored) and up. */
  x: number;
  y: number;
}

type Vec = [number, number, number];
const minus = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const length = (v: Vec) => Math.hypot(...v);
const clamp = (x: number, low: number, high: number) => Math.min(high, Math.max(low, x));
const fade = (a: number, b: number, x: number) => {
  const k = clamp((x - a) / (b - a), 0, 1);
  return k * k * (3 - 2 * k);
};
const angle = (a: Vec, b: Vec) => Math.acos(clamp((a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (length(a) * length(b) || 1), -1, 1));

/** `aspect` is the picture's width over its height; the tracker gives x and y as fractions of each. */
export function handPose(points: Point[], aspect: number): HandPose | null {
  if (points.length < 21) return null;
  // Mirrored, with y up and z towards the viewer.
  const p = points.map((q): Vec => [-q.x * aspect, -q.y, -(q.z ?? 0) * aspect]);
  const at = (i: number) => p[i]!;
  const palm = length(minus(at(9), at(0))) || 1;

  const curl = [5, 9, 13, 17].map((base) => {
    const bones = [minus(at(base), at(0)), minus(at(base + 1), at(base)), minus(at(base + 2), at(base + 1)), minus(at(base + 3), at(base + 2))];
    // A straight finger still measures about half a radian, from the way fingers fan out from the wrist.
    const bend = angle(bones[0]!, bones[1]!) + angle(bones[1]!, bones[2]!) + angle(bones[2]!, bones[3]!);
    return clamp((bend - 0.5) / 2.6, 0, 1);
  }) as HandPose["curl"];

  const touching = 1 - fade(0.18, 0.75, length(minus(at(4), at(8))) / palm);
  const tucked = 0.75 * (1 - fade(0.3, 0.62, length(minus(at(4), at(5))) / palm));

  const up = minus(at(9), at(0));
  const roll = Math.atan2(-up[0], up[1]);
  // Index knuckle to little-finger knuckle, with the lean taken out.
  const across = minus(at(5), at(17));
  const level = across[0] * Math.cos(-roll) - across[1] * Math.sin(-roll);
  const thumbSide = Math.abs(level) < 0.12 * palm ? null : level < 0 ? "left" : "right";
  const centre = [(at(0)[0] + at(9)[0]) / 2, (at(0)[1] + at(9)[1]) / 2];
  return {
    curl,
    thumb: Math.max(touching, tucked),
    roll,
    yaw: clamp(Math.atan2(across[2], Math.abs(level)) * (level < 0 ? 1 : -1), -1.1, 1.1),
    pitch: clamp(Math.atan2(up[2], Math.hypot(up[0], up[1])), -0.8, 0.8),
    thumbSide,
    x: (centre[0]! / aspect + 0.5) * 2,
    y: (centre[1]! + 0.5) * 2,
  };
}

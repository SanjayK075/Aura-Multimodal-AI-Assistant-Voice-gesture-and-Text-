import { useEffect, useMemo, useState } from "react";

import { lookAngle, type Tracked } from "../lib/orbits";

const SIZE = 320;
const RADIUS = 132;

/** Straight up is the middle, the horizon is the edge. North is at the top and east on the left, as when you look up. */
function onChart(azimuth: number, elevation: number): { x: number; y: number } {
  const r = ((90 - elevation) / 90) * RADIUS;
  const a = (azimuth * Math.PI) / 180;
  return { x: SIZE / 2 - Math.sin(a) * r, y: SIZE / 2 - Math.cos(a) * r };
}

/** The sky above a place, with every satellite that is up right now moving across it. */
export function SkyChart({ tracked, observer }: { tracked: Tracked[]; observer: { lat: number; lon: number; name: string } }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const up = useMemo(
    () =>
      tracked
        .map((satellite) => ({ satellite, look: lookAngle(satellite, observer, now) }))
        .filter((s) => s.look !== null && s.look.elevation > 0)
        .map((s) => ({ id: s.satellite.id, name: s.satellite.name, ...s.look! }))
        .sort((a, b) => b.elevation - a.elevation),
    [tracked, observer, now],
  );
  const named = new Set(up.slice(0, 4).map((s) => s.id));
  return (
    <figure className="sky-chart">
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${up.length} satellites above ${observer.name} right now`}>
        {[1, 2 / 3, 1 / 3].map((k) => (
          <circle key={k} cx={SIZE / 2} cy={SIZE / 2} r={RADIUS * k} className="sky-ring" data-horizon={k === 1} />
        ))}
        <path d={`M${SIZE / 2 - RADIUS} ${SIZE / 2}h${RADIUS * 2}M${SIZE / 2} ${SIZE / 2 - RADIUS}v${RADIUS * 2}`} className="sky-ring" />
        {(
          [
            ["N", 0],
            ["E", 90],
            ["S", 180],
            ["W", 270],
          ] as const
        ).map(([letter, azimuth]) => {
          const { x, y } = onChart(azimuth, -10);
          return (
            <text key={letter} x={x} y={y + 5} className="sky-compass">
              {letter}
            </text>
          );
        })}
        {up.map((s) => {
          const { x, y } = onChart(s.azimuth, s.elevation);
          const right = x > SIZE * 0.6;
          return (
            <g key={s.id} transform={`translate(${x} ${y})`}>
              <title>{`${s.name}, ${Math.round(s.elevation)}° above the horizon`}</title>
              <circle r={named.has(s.id) ? 4.5 : 2.5} className="sky-dot" data-high={named.has(s.id)} />
              {named.has(s.id) && (
                <text x={right ? -9 : 9} y={4} textAnchor={right ? "end" : "start"} className="sky-name">
                  {s.name.length > 18 ? `${s.name.slice(0, 17)}…` : s.name}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="muted small">
        {up.length === 0 ? "Nothing from this group is up right now." : "Hold it overhead: the middle is straight up, the edge is the horizon."}
      </figcaption>
    </figure>
  );
}

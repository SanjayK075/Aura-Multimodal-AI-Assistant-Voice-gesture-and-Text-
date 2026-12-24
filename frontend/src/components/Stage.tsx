import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { globeControl } from "../lib/globeControl";
import type { PageId } from "../lib/router";
import { Runner } from "../scenes/runner";
import { globePointsOf, useStore } from "../store/useStore";
import type { GeoPoint } from "../store/types";

/** Names beside the markers on the Earth. Plain text over the picture, so it stays crisp. */
function MarkerLabels({ points }: { points: GeoPoint[] }) {
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let request = 0;
    const place = () => {
      [...(container.current?.children ?? [])].forEach((node, i) => {
        const at = globeControl.labels[i];
        const { style } = node as HTMLElement;
        style.opacity = at?.visible ? "1" : "0";
        if (at) style.transform = `translate3d(${at.x}px, ${at.y}px, 0)`;
      });
      request = requestAnimationFrame(place);
    };
    request = requestAnimationFrame(place);
    return () => cancelAnimationFrame(request);
  }, []);
  return (
    <div className="globe-labels" ref={container} aria-hidden="true">
      {points.map((point, i) => (
        <span key={`${point.label}-${i}`} className="globe-label">
          {point.label}
        </span>
      ))}
    </div>
  );
}

/**
 * The 3D scene behind the page. Each page has its own; one renderer draws them all.
 * On Earth Watch it can be dragged and zoomed. If this browser can't draw it, the
 * page's plain background shows instead.
 */
export function Stage({ page }: { page: PageId }) {
  const host = useRef<HTMLDivElement>(null);
  const runner = useRef<Runner | null>(null);
  const current = useRef(page);
  const [life, setLife] = useState(0);
  const restart = useCallback(() => setLife((n) => Math.min(3, n + 1)), []);
  const panels = useStore((s) => s.panels);
  const focus = useStore((s) => s.globeFocus);
  const points = useMemo(() => globePointsOf(panels), [panels]);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const earth = page === "earth";

  useEffect(() => {
    try {
      runner.current = new Runner(host.current!, restart);
    } catch (error) {
      console.warn("3D scenes need WebGL, which this browser didn't provide.", error);
      return;
    }
    void runner.current.show(current.current);
    return () => {
      runner.current?.dispose();
      runner.current = null;
    };
  }, [life, restart]);

  useEffect(() => {
    current.current = page;
    void runner.current?.show(page);
  }, [page]);

  useEffect(() => {
    if (focus) globeControl.faceTowards(focus.lat, focus.lon);
  }, [focus]);

  return (
    <div
      className="stage"
      ref={host}
      data-interactive={earth}
      data-globe-surface={earth || undefined}
      onPointerDown={(event) => {
        if (!earth || event.button !== 0) return;
        drag.current = { x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        globeControl.rotateBy(event.clientX - drag.current.x, event.clientY - drag.current.y);
        drag.current = { x: event.clientX, y: event.clientY };
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onWheel={(event) => earth && globeControl.setZoom(globeControl.zoom * (1 - event.deltaY * 0.001))}
    >
      <div className="stage-shade" />
      {earth && <MarkerLabels points={points} />}
    </div>
  );
}

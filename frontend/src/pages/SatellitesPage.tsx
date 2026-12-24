import { useMemo, useState } from "react";

import { Card, Loaded, PageShell, SearchField, Segmented, SourceNote, useTool } from "../components/page/kit";
import { buildTracked } from "../lib/orbits";
import { SkyChart } from "../components/SkyChart";
import { useStore } from "../store/useStore";
import type { SatellitesData } from "../store/types";

const GROUPS = [
  { value: "stations", label: "Space stations" },
  { value: "visual", label: "Brightest" },
  { value: "starlink", label: "Starlink" },
  { value: "gps-ops", label: "GPS" },
  { value: "weather", label: "Weather" },
  { value: "science", label: "Science" },
];

export function SatellitesPage() {
  const defaultCity = useStore((s) => s.settings.defaultCity);
  const [group, setGroup] = useState("stations");
  const [city, setCity] = useState(defaultCity || "Chennai");
  const state = useTool("get_satellites", { group, city });
  const data = state.response?.panel as SatellitesData | undefined;

  const tracked = useMemo(() => (data ? buildTracked(data.elements) : []), [data]);

  return (
    <PageShell id="satellites" actions={<SearchField value={city} onSubmit={setCity} placeholder="Where are you?" label="Observer city" />}>
      <Card title={data?.observer ? `The sky over ${data.observer.name} now` : "The sky now"}>
        <Segmented label="Satellite group" value={group} options={GROUPS} onChange={setGroup} />
        <Loaded state={state}>
          {() =>
            data?.observer ? <SkyChart tracked={tracked} observer={data.observer} /> : <p className="empty">Type a city above to see its sky.</p>
          }
        </Loaded>
        <p className="muted small">
          {data ? `${data.count} tracked. ` : ""}Each dot is worked out in your browser from orbital data (the SGP4 model), so it keeps moving without
          asking the server.
        </p>
      </Card>
      <Card title={`Overhead ${data?.observer ? "at " + data.observer.name : ""}`}>
        <Loaded state={state}>
          {() =>
            data && data.overhead.length > 0 ? (
              <ol className="rows">
                {data.overhead.map((s) => (
                  <li key={s.norad_id} className="sat-row">
                    <div>
                      <p className="row-title">{s.name}</p>
                      <p className="row-meta">
                        <span>{s.alt_km} km up</span>
                        <span>
                          look {s.direction} ({s.azimuth}°)
                        </span>
                      </p>
                    </div>
                    <span className="elev-bar" title={`${s.elevation}° above the horizon`}>
                      <i style={{ width: `${Math.min(100, (s.elevation / 90) * 100)}%` }} />
                      <b>{s.elevation}°</b>
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="empty">None of these are above the horizon right now. Try another group or check again in a few minutes.</p>
            )
          }
        </Loaded>
        {data && <SourceNote data={state.response!} />}
      </Card>
      <p className="muted small">The spacecraft beside this is NASA's own 3D model of Aura, a satellite launched in 2004 to study the air.</p>
    </PageShell>
  );
}

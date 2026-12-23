import { HandIcon, MicIcon } from "../components/icons";
import { useTool } from "../components/page/kit";
import { PAGE_ICONS } from "../components/pageIcons";
import { ask, toggleMic } from "../lib/assistant";
import { navigate, PAGES } from "../lib/router";
import { useGlobeStage } from "../lib/useGlobeLayout";
import type { SpaceData, WeatherData } from "../store/types";
import { useStore } from "../store/useStore";

const FEATURES = PAGES.filter((page) => page.id !== "home");
const EXAMPLE = "Compare the weather in Pune and Delhi, then recommend one";

function WeatherTile() {
  const city = useStore((s) => s.settings.defaultCity);
  const weather = useTool("get_weather", city ? { city, days: 1 } : null);
  const w = weather.response?.panel as WeatherData | null | undefined;
  const temperature = w?.current.temperature;
  const note = !city ? "Add your city in Settings" : weather.error ? "Couldn't load it. Tap to open" : (w?.current.description ?? "Loading");
  return (
    <button type="button" className="tile tile-weather" onClick={() => (city ? navigate("weather") : useStore.getState().setDrawer("settings"))}>
      <span className="tile-value" data-text={!city || undefined}>
        {!city ? "Weather" : temperature == null ? "–" : `${Math.round(temperature)}°`}
      </span>
      <span className="tile-place">
        {city}
        <small>{note}</small>
      </span>
    </button>
  );
}

function PictureTile() {
  const state = useTool("get_space_picture", {});
  const data = state.response?.panel as SpaceData | null | undefined;
  const note = data ? data.title : state.error ? "Couldn't load it. Tap to try again" : "Loading";
  const caption = (
    <span className="tile-caption">
      NASA picture of the day
      <small>{note}</small>
    </span>
  );
  if (!data?.image) {
    return (
      <button type="button" className="tile tile-photo" onClick={state.reload}>
        {caption}
      </button>
    );
  }
  return (
    <a className="tile tile-photo" href={data.hd_image ?? data.image} target="_blank" rel="noopener noreferrer" title={data.explanation ?? undefined}>
      <img src={data.image} alt="" />
      {caption}
    </a>
  );
}

/** A split screen: Aura and what's live now on the tangerine panel, the pages and the turning Earth beside it. */
export function HomePage() {
  useGlobeStage({ frame: { centre: 0.82, height: 0.47, width: 0.205 } }, { rings: false, terminator: false });
  const micOn = useStore((s) => s.micOn);
  const cameraOn = useStore((s) => s.cameraOn);
  const config = useStore((s) => s.config);

  const runExample = () => {
    navigate("command");
    void ask(EXAMPLE);
  };

  return (
    <div className="home">
      <section className="home-panel">
        <h1 className="hero-title">Aura</h1>
        <p className="hero-tag">
          Talk to it, wave at it, or just click. Aura plans multi-step jobs, calls real weather, GitHub, news and satellite data, and shows its working.
        </p>
        <div className="hero-actions">
          <button type="button" className="btn primary big" onClick={toggleMic}>
            <MicIcon size={22} /> {micOn ? "Listening, tap to stop" : "Start talking"}
          </button>
          <button type="button" className="btn big" onClick={() => useStore.getState().setCamera(!cameraOn)}>
            <HandIcon size={22} /> {cameraOn ? "Hand control is on" : "Turn on hand control"}
          </button>
        </div>
        <p className="hero-hint">
          Try{" "}
          <button type="button" className="hero-example" onClick={runExample}>
            {EXAMPLE}
          </button>
        </p>
        <div className="tiles" aria-label="Live now">
          <WeatherTile />
          <PictureTile />
        </div>
        {config && (
          <p className="hero-meta">
            {config.demo ? "Demo mode, no AI key set" : `Answering with ${config.provider}, ${config.model}`}
          </p>
        )}
      </section>

      <div className="home-window" aria-hidden="true" />

      <nav className="home-pages" aria-label="All pages">
        {FEATURES.map((page) => (
          <button type="button" className="home-page" key={page.id} title={page.blurb} onClick={() => navigate(page.id)}>
            {PAGE_ICONS[page.id](28)}
            {page.title}
          </button>
        ))}
      </nav>
    </div>
  );
}

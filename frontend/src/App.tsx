import { lazy, Suspense, useEffect, useLayoutEffect, type ReactNode } from "react";

import { HandCursors, Toasts } from "./components/CameraPreview";
import { ConfirmCard } from "./components/ConfirmCard";
import { Dock } from "./components/Dock";
import { Drawer } from "./components/drawers/Drawer";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { SwipeHint } from "./components/SwipeHint";
import { TopBar } from "./components/TopBar";
import { ask, handleUtterance, stopEverything } from "./lib/assistant";
import { startConnection } from "./lib/connection";
import { globeControl } from "./lib/globeControl";
import { handTracker } from "./lib/handTracker";
import { slideDirection, useRoute, type PageId } from "./lib/router";
import { columnSide, columnWidth } from "./lib/stageLayout";
import { HomePage } from "./pages/HomePage";
import { useStore } from "./store/useStore";

// Home is in the first download. Everything else follows once Home is on screen, so the
// app opens quickly and changing page is still instant.
const LOADERS = {
  stage: () => import("./components/Stage").then((m) => ({ default: m.Stage })),
  command: () => import("./pages/CommandPage").then((m) => ({ default: m.CommandPage })),
  agent: () => import("./pages/AgentPage").then((m) => ({ default: m.AgentPage })),
  weather: () => import("./pages/WeatherPage").then((m) => ({ default: m.WeatherPage })),
  earth: () => import("./pages/EarthPage").then((m) => ({ default: m.EarthPage })),
  satellites: () => import("./pages/SatellitesPage").then((m) => ({ default: m.SatellitesPage })),
  map: () => import("./pages/MapPage").then((m) => ({ default: m.MapPage })),
  news: () => import("./pages/NewsPage").then((m) => ({ default: m.NewsPage })),
  github: () => import("./pages/GithubPage").then((m) => ({ default: m.GithubPage })),
  memory: () => import("./pages/MemoryPage").then((m) => ({ default: m.MemoryPage })),
};
const Stage = lazy(LOADERS.stage);
const CommandPage = lazy(LOADERS.command);
const AgentPage = lazy(LOADERS.agent);
const WeatherPage = lazy(LOADERS.weather);
const EarthPage = lazy(LOADERS.earth);
const SatellitesPage = lazy(LOADERS.satellites);
const MapPage = lazy(LOADERS.map);
const NewsPage = lazy(LOADERS.news);
const GithubPage = lazy(LOADERS.github);
const MemoryPage = lazy(LOADERS.memory);

/** Fetch the other pages one at a time while nothing else is going on. */
function usePreloadedPages(): void {
  useEffect(() => {
    let stopped = false;
    const timer = window.setTimeout(async () => {
      for (const load of Object.values(LOADERS)) {
        if (stopped) return;
        await load().catch(() => undefined);
      }
    }, 2500);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, []);
}

const PAGE_BODIES: Record<PageId, () => ReactNode> = {
  home: () => <HomePage />,
  command: () => <CommandPage />,
  agent: () => <AgentPage />,
  weather: () => <WeatherPage />,
  earth: () => <EarthPage />,
  satellites: () => <SatellitesPage />,
  map: () => <MapPage />,
  news: () => <NewsPage />,
  github: () => <GithubPage />,
  memory: () => <MemoryPage />,
};

/** Pages whose scene is a brightly lit studio. Text is dark on these and light on the rest. */
const BRIGHT: PageId[] = ["home", "command"];

/** Shows the current page. Changing page replaces it and slides the new one in from the side the hand or button moved. */
function PageHost() {
  const route = useRoute();
  return (
    <div className="page-host">
      <div className="page" key={route.id} data-page={route.id} data-slide={slideDirection() === 1 ? "next" : "previous"}>
        <ErrorBoundary
          resetKey={route.id}
          fallback={(retry) => (
            <div className="crash" role="alert">
              <h1>This page hit a problem</h1>
              <p>The rest of Aura still works.</p>
              <button type="button" className="btn primary big" onClick={retry}>
                Try again
              </button>
            </div>
          )}
        >
          <Suspense fallback={null}>{PAGE_BODIES[route.id]()}</Suspense>
        </ErrorBoundary>
      </div>
    </div>
  );
}

export function App() {
  useEffect(startConnection, []);
  usePreloadedPages();
  const route = useRoute();

  // The stylesheet lays everything out from these. The 3D scene uses the same numbers to stay clear of the text.
  useLayoutEffect(() => {
    const { dataset, style } = document.documentElement;
    const measure = () => {
      dataset.page = route.id;
      dataset.theme = BRIGHT.includes(route.id) ? "light" : "dark";
      dataset.side = columnSide(route.id);
      style.setProperty("--rail", `${columnWidth(route.id, window.innerWidth)}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [route.id]);

  useEffect(() => {
    // Show the guide once, the first time someone opens the app.
    const { settings, setDrawer, updateSettings } = useStore.getState();
    if (!settings.helpSeen) {
      setDrawer("help");
      updateSettings({ helpSeen: true });
    }

    const onKey = (event: KeyboardEvent) => {
      const state = useStore.getState();
      if (event.key === "Escape" && !state.drawer && (state.busy || state.phase === "speaking")) stopEverything();
    };
    window.addEventListener("keydown", onKey);

    // ?testhooks in the address exposes ways to feed in hand positions and spoken
    // phrases without a camera or microphone. Used by the automated browser test,
    // and handy for debugging gestures.
    if (new URLSearchParams(window.location.search).has("testhooks")) {
      (window as unknown as Record<string, unknown>).__aura = {
        store: useStore,
        globe: globeControl,
        ask,
        /** Behave as if this phrase had just been heard by the microphone. */
        say: (text: string, confidence = 0.9) => handleUtterance(text, confidence),
        injectHands: (hands: { x: number; y: number }[][], now?: number) =>
          handTracker.process(hands, now ?? performance.now()),
      };
    }
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <ErrorBoundary resetKey={route.id} fallback={() => null}>
        <Suspense fallback={null}>
          <Stage page={route.id} />
        </Suspense>
      </ErrorBoundary>
      <PageHost />
      <TopBar />
      <Dock />
      <Drawer />
      <ConfirmCard />
      <SwipeHint />
      <Toasts />
      <HandCursors />
    </>
  );
}

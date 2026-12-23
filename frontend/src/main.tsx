import "@fontsource-variable/archivo/wdth.css";
import "@fontsource-variable/hanken-grotesk";
import "./styles/app.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";

// After a new version is deployed, a page left open asks for files that no longer exist.
// Reload once to pick up the new version.
window.addEventListener("vite:preloadError", (event) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem("aura.reloaded") ?? 0) < 30_000) return;
    sessionStorage.setItem("aura.reloaded", String(Date.now()));
  } catch {
    return;
  }
  event.preventDefault();
  window.location.reload();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary
      fallback={() => (
        <div className="crash" role="alert">
          <h1>Aura hit a problem</h1>
          <p>Reloading usually fixes it. Your history is safe.</p>
          <button type="button" className="btn primary big" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      )}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

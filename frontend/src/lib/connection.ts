/**
 * Reaching the backend, and keeping it awake.
 *
 * The free host puts the server to sleep after 15 quiet minutes and takes up to
 * a minute to wake it. So: knock as early as possible, say what is happening
 * while it wakes, keep it awake while Aura is open, and quietly start again if
 * it goes away.
 */
import { useStore } from "../store/useStore";
import { api, HOSTED } from "./api";

/** One attempt may be held open by the host while the server boots, so give it time. */
const ATTEMPT_MS = 40_000;
const RETRY_MS = 2500;
/** Waking is normal for this long on a hosted server. Locally a failure means it isn't running. */
const WAKING_MS = 90_000;
const KEEP_AWAKE_MS = 9 * 60_000;

let connecting = false;
let timer = 0;

/** Start (or restart) connecting. Calling it while already connecting does nothing. */
export function connect(): void {
  if (connecting) return;
  connecting = true;
  useStore.getState().setConnection("connecting");
  const started = Date.now();

  const attempt = async () => {
    const controller = new AbortController();
    const giveUp = window.setTimeout(() => controller.abort(), ATTEMPT_MS);
    try {
      const config = await api.config(controller.signal);
      if (!connecting) return;
      connecting = false;
      useStore.getState().setConnection("ready", config);
    } catch {
      if (!connecting) return;
      if (!HOSTED || Date.now() - started > WAKING_MS) useStore.getState().setConnection("unreachable");
      timer = window.setTimeout(attempt, RETRY_MS);
    } finally {
      window.clearTimeout(giveUp);
    }
  };
  void attempt();
}

/** Connect now, and stop the server dozing off while someone has Aura open. */
export function startConnection(): () => void {
  connect();
  const ping = window.setInterval(() => {
    if (document.visibilityState === "visible") void api.health().catch(() => connect());
  }, KEEP_AWAKE_MS);
  // Coming back to a tab left open for a while: check before the next question does.
  let hiddenAt = 0;
  const onVisibility = () => {
    if (document.visibilityState === "hidden") hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > KEEP_AWAKE_MS) void api.health().catch(() => connect());
  };
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    connecting = false;
    window.clearTimeout(timer);
    window.clearInterval(ping);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}

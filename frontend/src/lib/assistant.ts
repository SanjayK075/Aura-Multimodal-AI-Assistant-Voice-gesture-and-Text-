/**
 * The conductor: sends questions, applies the streamed reply to the screen,
 * speaks the answer, and runs spoken interface commands.
 *
 * Voice, typing, quick-action buttons and follow-up chips all end up calling
 * ask(), so every input method behaves identically.
 */
import { useStore } from "../store/useStore";
import type { AgentConfirm, AgentRun, AgentStep, PanelData } from "../store/types";
import { ApiError, api, streamChat } from "./api";
import { connect } from "./connection";
import { currentPage, navigate, pageById, swipePage, type PageId } from "./router";
import { feed } from "../scenes/feed";
import { globeControl } from "./globeControl";
import { takeSpeakable, toSpeech } from "./markdown";
import { Recognizer, Speaker, speechSupport } from "./speech";
import {
  isEcho,
  isStopPhrase,
  looksLikeRequest,
  parseVoiceCommand,
  parseYesNo,
  stripWakeWord,
  type QuickName,
  type VoiceCommand,
} from "./voiceCommands";

/** Pages that show an answer where they are; asking from any other page takes you to Command. */
const ANSWERS_IN_PLACE: PageId[] = ["command", "agent"];

/** When the wake word is on, speech only counts for this long after "Hey Aura". */
const AWAKE_WINDOW_MS = 12_000;
let awakeUntil = 0;

const speaker = new Speaker();
speaker.onWord = () => (feed.wordAt = performance.now());
/** The microphone stays open while Aura talks (so "stop" can interrupt), so it must not take Aura's own voice for a request. */
let speakingNow = false;
let lastSpoken = "";
let spokeAt = 0;
/** How long after a reply the microphone may still be catching its tail end. */
const ECHO_WINDOW_MS = 6000;
let activeRequest: AbortController | null = null;
let errorTimer: number | null = null;

const recognizer = new Recognizer({
  onInterim: (text) => {
    if (speakingNow) {
      // Barge-in: act on "stop" the moment it is heard, without waiting for a pause.
      if (text && isStopPhrase(text)) stopEverything();
      return; // anything else is probably Aura's own voice; don't show it as the person's
    }
    if (text) feed.wordAt = performance.now();
    useStore.getState().setCaption({ interim: text });
  },
  onFinal: (text, confidence) => handleUtterance(text, confidence),
  onStopped: (problem) => {
    const store = useStore.getState();
    store.setMic(false);
    store.setCaption({ interim: "" });
    if (problem) store.toast(problem, "error");
  },
});

function timezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function titleFor(question: string): string {
  const clean = question.replace(/\s+/g, " ").trim();
  return clean.length > 54 ? `${clean.slice(0, 52).trimEnd()}…` : clean;
}

/** Scroll a panel's content by one page. Used by the next/previous buttons and voice. */
export function scrollPanel(id: string, direction: 1 | -1): void {
  const body = document.querySelector<HTMLElement>(`[data-panel-id="${id}"] [data-panel-body]`);
  if (!body) return;
  body.scrollBy({ top: direction * body.clientHeight * 0.85, behavior: "smooth" });
}

function endSpeech(): void {
  if (!speakingNow) return;
  speakingNow = false;
  spokeAt = Date.now();
}

/** Cut off speech right now. */
function cancelSpeech(): void {
  speaker.cancel();
  endSpeech();
}

export function stopSpeaking(): void {
  cancelSpeech();
  recognizer.resume();
  const store = useStore.getState();
  if (store.phase === "speaking") store.setPhase("idle");
}

/** Abandon the current question and any speech. */
export function stopEverything(): void {
  activeRequest?.abort();
  activeRequest = null;
  stopSpeaking();
  const store = useStore.getState();
  store.setBusy(false);
  store.setPhase("idle");
  for (const panel of store.panels) {
    if (panel.streaming) store.updatePanel(panel.id, { streaming: false });
  }
}

export function speak(text: string): void {
  const store = useStore.getState();
  const spoken = toSpeech(text);
  if (store.muted || !speechSupport.synthesis || !spoken) {
    store.setPhase("idle");
    return;
  }
  store.setPhase("speaking");
  speakingNow = true;
  lastSpoken = spoken;
  speaker.speak(
    spoken,
    { voiceURI: store.settings.voiceURI, rate: store.settings.speechRate, lang: store.settings.speechLang },
    () => {
      endSpeech();
      recognizer.resume();
      if (useStore.getState().phase === "speaking") useStore.getState().setPhase("idle");
    },
  );
}

/**
 * Start speaking a reply that is still arriving. Returns false when nothing should
 * be spoken (muted, or no speech synthesis), so the caller can skip queueing.
 */
function startStreamingSpeech(): boolean {
  const store = useStore.getState();
  if (store.muted || !speechSupport.synthesis) return false;
  store.setPhase("speaking");
  speakingNow = true;
  lastSpoken = "";
  speaker.startStream(
    { voiceURI: store.settings.voiceURI, rate: store.settings.speechRate, lang: store.settings.speechLang },
    () => {
      endSpeech();
      recognizer.resume();
      if (useStore.getState().phase === "speaking") useStore.getState().setPhase("idle");
    },
  );
  return true;
}

function fail(message: string): void {
  const store = useStore.getState();
  store.toast(message, "error");
  store.setCaption({ aura: message });
  store.setBusy(false);
  store.setPhase("error", message);
  if (errorTimer !== null) window.clearTimeout(errorTimer);
  errorTimer = window.setTimeout(() => {
    if (useStore.getState().phase === "error") useStore.getState().setPhase("idle");
  }, 5000);
}

/** A question asked while the server was waking, answered as soon as it is up. */
let waiting: string | null = null;

useStore.subscribe((state, previous) => {
  if (state.connection !== "ready" || previous.connection === "ready" || waiting === null) return;
  const question = waiting;
  waiting = null;
  void ask(question);
});

function waitForServer(question: string): void {
  waiting = question;
  const store = useStore.getState();
  store.setBusy(false);
  store.setPhase("idle");
  store.setCaption({ you: question, interim: "", aura: "" });
  store.toast("The server is waking up. I'll answer as soon as it's ready.");
}

const PROVIDER_NAMES: Record<string, string> = { gemini: "Gemini", groq: "Groq", "groq-fast": "Groq", openai_compat: "The backup model" };

/** Keep the model shown on screen in step with the one that really answered. */
function noteProvider(provider: string, model: string): void {
  const store = useStore.getState();
  const { config } = store;
  if (!config || config.demo || !PROVIDER_NAMES[provider] || (config.provider === provider && config.model === model)) return;
  if (PROVIDER_NAMES[config.provider] !== PROVIDER_NAMES[provider]) store.toast(`${PROVIDER_NAMES[provider]} answered this one.`);
  store.setConnection(store.connection, { ...config, provider, model });
}

export async function ask(question: string): Promise<void> {
  const text = question.trim();
  const store = useStore.getState();
  if (!text) return;
  if (store.connection !== "ready") {
    waitForServer(text);
    return;
  }
  const limit = store.config?.max_message_chars ?? 2000;
  if (text.length > limit) {
    store.toast(`That's too long. Keep it under ${limit} characters.`, "error");
    return;
  }

  // A new question replaces whatever was in progress.
  activeRequest?.abort();
  cancelSpeech();
  const controller = new AbortController();
  activeRequest = controller;

  if (!ANSWERS_IN_PLACE.includes(currentPage().id)) navigate("command");
  const agentMode = store.settings.agentMode;
  const turnId = `t${Date.now()}`;
  store.setBusy(true);
  store.setPhase("thinking");
  store.setFollowups([]);
  store.setCaption({ you: text, interim: "", aura: "" });

  let answer = "";
  let answerPanelId: string | null = null;
  let firstToolPanelId: string | null = null;
  const turnPanels: string[] = [];
  let finished = false;
  let frame: number | null = null;
  // Speech starts at the first finished sentence instead of waiting for the whole reply.
  let spokenUpTo = 0; // how much of `answer` has been queued for speech
  let voiceOn = false; // a streaming speech session is open for this turn
  const speakAhead = (final: boolean) => {
    let piece: string;
    if (final) {
      piece = answer.slice(spokenUpTo);
      spokenUpTo = answer.length;
    } else {
      const found = takeSpeakable(answer, spokenUpTo);
      if (!found.text) return;
      piece = found.text;
      spokenUpTo = found.next;
    }
    const spoken = toSpeech(piece);
    if (spoken && !voiceOn && !useStore.getState().muted) voiceOn = startStreamingSpeech();
    if (voiceOn && spoken) {
      if (useStore.getState().phase !== "speaking") useStore.getState().setPhase("speaking");
      speaker.pushStream(spoken);
      lastSpoken = `${lastSpoken} ${spoken}`.trim();
    }
    if (final && voiceOn) speaker.endStream();
  };

  /** Put the reply text on screen: beside the data if a tool ran, else in its own panel. */
  const render = (streaming: boolean) => {
    frame = null;
    const s = useStore.getState();
    s.setCaption({ aura: toSpeech(answer) }); // subtitles show what is spoken, without Markdown symbols
    if (firstToolPanelId) {
      s.updatePanel(firstToolPanelId, { summary: answer, streaming });
      return;
    }
    if (!answer) return;
    const data: PanelData = { type: "answer", title: titleFor(text), question: text, text: answer };
    if (answerPanelId) {
      s.updatePanel(answerPanelId, { data, streaming });
    } else {
      answerPanelId = s.addPanel(data, turnId, { streaming });
      turnPanels.push(answerPanelId);
    }
  };
  // Text arrives many times a second; redraw at most once per animation frame.
  const schedule = () => {
    if (frame === null) frame = window.requestAnimationFrame(() => render(true));
  };
  const settle = () => {
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
    const s = useStore.getState();
    for (const id of turnPanels) s.updatePanel(id, { streaming: false });
  };

  const patchAgent = (update: (run: AgentRun) => AgentRun) =>
    useStore.getState().setAgent((run) => (run && run.id === runId ? update(run) : run));
  let runId = "";
  const runPanels: PanelData[] = [];

  const onEvent = (event: string, data: Record<string, unknown>) => {
    if (controller.signal.aborted) return;
    const s = useStore.getState();
    switch (event) {
      case "meta":
        s.setConversation(String(data.conversation_id));
        runId = String(data.run_id ?? "");
        s.setAgent({
          id: runId, task: text, status: "planning", plan: null, steps: {}, confirm: null, answer: "",
          timings: null, latencyMs: null, startedAt: Date.now(), panels: [], error: null,
        });
        break;
      case "plan": {
        const plan = data as unknown as NonNullable<AgentRun["plan"]>;
        patchAgent((run) => ({
          ...run, status: "running", plan,
          steps: Object.fromEntries(plan.steps.map((st) => [st.id, { ...st, state: "pending", attempts: 0, started_ms: null, duration_ms: null, summary: "", error: null, source: null, cached: false } as AgentStep])),
        }));
        s.setPhase("tool", `Running ${plan.steps.length} steps`);
        break;
      }
      case "step": {
        const step = data as unknown as AgentStep;
        patchAgent((run) => ({ ...run, steps: { ...run.steps, [step.id]: { ...run.steps[step.id], ...step } } }));
        if (step.state === "done" || step.state === "failed") {
          const steps = Object.values(useStore.getState().agent?.steps ?? {});
          const finished = steps.filter((x) => x.state === "done" || x.state === "failed" || x.state === "skipped").length;
          s.setPhase("tool", `Step ${Math.min(finished + 1, steps.length)} of ${steps.length}`);
        }
        break;
      }
      case "confirm":
        s.setConfirmation(data as unknown as AgentConfirm);
        if (useStore.getState().settings.voiceMode === "handsfree") {
          voiceOn = false; // the question replaces any streaming speech; the answer starts a new session
          speak(String(data.prompt ?? "Shall I go ahead?"));
        }
        break;
      case "status":
        if (data.state === "tool") s.setPhase("tool", String(data.label ?? "Working"));
        else if (data.state === "answering") s.setPhase("answering");
        else s.setPhase("thinking");
        break;
      case "reset":
        // A short preface ("Let me check...") may already be playing; let it finish,
        // and speak the real answer after it.
        answer = "";
        spokenUpTo = 0;
        if (answerPanelId) {
          s.closePanel(answerPanelId);
          turnPanels.splice(turnPanels.indexOf(answerPanelId), 1);
          answerPanelId = null;
        }
        s.setCaption({ aura: "" });
        break;
      case "tool": {
        const panel = data.panel as PanelData | null;
        if (panel) {
          runPanels.push({ ...panel, source: data.source as string | null, source_url: data.source_url as string | null });
          const id = s.addPanel(
            { ...panel, source: data.source as string | null, source_url: data.source_url as string | null },
            turnId,
            { streaming: true },
          );
          turnPanels.push(id);
          firstToolPanelId ??= id;
        }
        break;
      }
      case "delta":
        answer += String(data.text ?? "");
        schedule();
        speakAhead(false);
        break;
      case "done":
        finished = true;
        s.setConfirmation(null);
        patchAgent((run) => ({
          ...run, status: "done", answer: String(data.text ?? ""), panels: runPanels,
          timings: (data.timings as AgentRun["timings"]) ?? null, latencyMs: Number(data.latency_ms ?? 0),
        }));
        {
          const final = String(data.text ?? answer);
          // Normally the final text is what streamed. If it differs, speak only what is new.
          if (!final.startsWith(answer.slice(0, spokenUpTo))) spokenUpTo = Math.min(spokenUpTo, final.length);
          answer = final;
        }
        if (frame !== null) window.cancelAnimationFrame(frame);
        render(false);
        settle();
        s.setFollowups((data.followups as string[] | undefined) ?? []);
        s.setBusy(false);
        noteProvider(String(data.provider ?? ""), String(data.model ?? ""));
        s.touchServer();
        if (voiceOn) speakAhead(true);
        else speak(answer);
        break;
      case "error":
        finished = true;
        if (voiceOn) speaker.endStream();
        settle();
        s.setConfirmation(null);
        patchAgent((run) => ({ ...run, status: "error", error: String(data.message ?? "") }));
        fail(String(data.message ?? "Something went wrong."));
        break;
    }
  };

  try {
    await streamChat(
      {
        message: text,
        conversation_id: store.conversationId,
        mode: agentMode,
        prefs: {
          default_city: store.settings.defaultCity,
          github_username: store.settings.githubUsername,
          news_region: store.settings.newsRegion,
          units: store.settings.units,
          timezone: timezone(),
        },
      },
      onEvent,
      controller.signal,
    );
    if (!finished && !controller.signal.aborted) {
      settle();
      fail("The connection dropped before the answer finished. Try again.");
    }
  } catch (error) {
    if ((error as Error).name === "AbortError" || controller.signal.aborted) {
      settle();
      return;
    }
    settle();
    if (error instanceof ApiError && error.status === 0 && useStore.getState().connection === "ready") {
      waitForServer(text); // it went to sleep, or is restarting: wake it and ask again
      connect();
      return;
    }
    fail(error instanceof ApiError ? error.message : "Something went wrong. Try again.");
  } finally {
    if (activeRequest === controller) activeRequest = null;
  }
}

// ---- voice ------------------------------------------------------------------

export function setMic(on: boolean): void {
  const store = useStore.getState();
  if (!on) {
    recognizer.stop(true);
    store.setMic(false);
    store.setCaption({ interim: "" });
    return;
  }
  if (!speechSupport.recognition) {
    store.toast("Voice input needs Chrome or Edge. You can still type your question.", "error");
    return;
  }
  stopSpeaking(); // pressing the mic interrupts the assistant
  store.setMic(true);
  recognizer.start(store.settings.speechLang);
}

export function toggleMic(): void {
  setMic(!useStore.getState().micOn);
}

/** Restart recognition after the speech language setting changes. */
export function refreshRecognizer(): void {
  const store = useStore.getState();
  if (store.micOn) recognizer.start(store.settings.speechLang);
}

export function handleUtterance(heardText: string, confidence: number): void {
  let text = heardText;
  const store = useStore.getState();

  if (speakingNow) {
    // While Aura talks the microphone mostly hears Aura. Only a stop phrase counts.
    if (isStopPhrase(text)) {
      store.setCaption({ you: text, interim: "" });
      const stop = parseVoiceCommand(text);
      if (stop) runCommand(stop);
    }
    return;
  }
  // The last words of a reply can reach the recognizer just after the speaker finishes.
  if (Date.now() - spokeAt < ECHO_WINDOW_MS && isEcho(text, lastSpoken)) return;


  // An action is waiting for a yes or no: that is the only thing this could be.
  if (store.confirmation) {
    const answer = parseYesNo(text);
    if (answer !== null) {
      store.setCaption({ you: text, interim: "" });
      void answerConfirmation(answer);
      return;
    }
  }

  // With the wake word on, ignore speech unless it starts with "Hey Aura" or follows it closely.
  if (store.settings.wakeWord) {
    const heard = stripWakeWord(text);
    if (heard === null && Date.now() > awakeUntil) return;
    awakeUntil = Date.now() + AWAKE_WINDOW_MS;
    if (heard !== null) {
      if (heard === "") {
        store.setCaption({ you: text, interim: "", aura: "I'm listening." });
        return;
      }
      text = heard;
    }
  }

  store.setCaption({ you: text, interim: "" });

  const command = parseVoiceCommand(text);
  if (command) {
    runCommand(command);
    return;
  }
  if (store.settings.voiceMode === "tap") {
    setMic(false); // one question per press
    void ask(text);
    return;
  }
  if (looksLikeRequest(text, confidence)) void ask(text);
}

/** Approve or refuse the action Aura is waiting on, from the confirmation card or by voice. */
export async function answerConfirmation(approved: boolean): Promise<void> {
  const store = useStore.getState();
  const pending = store.confirmation;
  if (!pending) return;
  store.setConfirmation(null);
  try {
    await api.confirm(pending.run_id, pending.step_id, approved);
  } catch {
    store.toast("That question had already expired.");
  }
}

/** Scroll whatever the current page scrolls (not a floating panel). */
function scrollCurrentPage(direction: 1 | -1): void {
  const element = document.querySelector<HTMLElement>(".page");
  element?.scrollBy({ top: direction * element.clientHeight * 0.8, behavior: "smooth" });
}

export function runCommand(command: VoiceCommand): void {
  const store = useStore.getState();
  const focused = store.panels.find((p) => p.id === store.focusedId) ?? store.panels[store.panels.length - 1];

  switch (command.type) {
    case "close":
      if (focused) store.closePanel(focused.id);
      break;
    case "closeAll":
      store.closeUnpinned();
      break;
    case "next":
      if (currentPage().id === "command" && focused) scrollPanel(focused.id, 1);
      else scrollCurrentPage(1);
      break;
    case "previous":
      if (currentPage().id === "command" && focused) scrollPanel(focused.id, -1);
      else scrollCurrentPage(-1);
      break;
    case "goto":
      navigate(command.page);
      store.toast(`Opened ${pageById(command.page).title}.`);
      break;
    case "flip": {
      const page = swipePage(command.step);
      store.flashSwipe(command.step === 1 ? "next" : "previous", page.title);
      break;
    }
    case "resetGlobe":
      globeControl.reset();
      break;
    case "bigger":
      if (focused) store.setPanelScale(focused.id, focused.scale * 1.25);
      break;
    case "smaller":
      if (focused) store.setPanelScale(focused.id, focused.scale * 0.8);
      break;
    case "move": {
      if (!focused) break;
      const step = 180;
      const [dx, dy] = {
        left: [-step, 0],
        right: [step, 0],
        up: [0, -step],
        down: [0, step],
      }[command.direction] as [number, number];
      store.movePanel(focused.id, dx, dy);
      break;
    }
    case "pin":
      if (focused && !focused.pinned) store.togglePin(focused.id);
      break;
    case "unpin":
      if (focused?.pinned) store.togglePin(focused.id);
      break;
    case "mute":
      store.setMuted(true);
      stopSpeaking();
      break;
    case "unmute":
      store.setMuted(false);
      break;
    case "stop":
      stopEverything();
      break;
    case "openDrawer":
      store.setDrawer(command.drawer);
      break;
    case "closeDrawer":
      store.setDrawer(null);
      break;
    case "camera":
      store.setCamera(command.on);
      break;
    case "stopListening":
      setMic(false);
      break;
    case "newConversation":
      stopEverything();
      store.newConversation();
      break;
    case "quick":
      if (command.action === "weather" && !store.settings.defaultCity) {
        void ask("What's the weather like?"); // no saved city: let the model ask which one
      } else {
        runQuickAction(command.action);
      }
      break;
  }
}

// ---- quick actions ------------------------------------------------------------

export type QuickAction = QuickName;

/** One-press requests on the dock. Each is just a preset question. */
export function runQuickAction(action: QuickAction): void {
  const store = useStore.getState();
  const { defaultCity, githubUsername } = store.settings;
  switch (action) {
    case "weather":
      if (!defaultCity) {
        store.toast("Add your city in Settings to use this button, or ask for any city by name.");
        store.setDrawer("settings");
        return;
      }
      void ask(`What's the weather in ${defaultCity}?`);
      break;
    case "github":
      if (!githubUsername) {
        store.toast("Add your GitHub username in Settings to use this button.");
        store.setDrawer("settings");
        return;
      }
      void ask("Show my GitHub repositories");
      break;
    case "news":
      void ask("Show the top news headlines");
      break;
    case "wikipedia":
      void ask("Show today's featured Wikipedia article");
      break;
    case "space":
      void ask("Show NASA's picture of the day");
      break;
  }
}

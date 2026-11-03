/**
 * Speaking a reply while it is still arriving: Aura starts at the first finished
 * sentence instead of waiting for the whole answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", () => ({
  ApiError: class ApiError extends Error {},
  api: {},
  streamChat: vi.fn(async () => undefined),
}));

import { streamChat } from "../lib/api";
import { ask } from "../lib/assistant";
import { takeSpeakable } from "../lib/markdown";
import { useStore } from "../store/useStore";

class FakeUtterance {
  voice: unknown = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

const spoken: FakeUtterance[] = [];
const synth = {
  speaking: false,
  pending: false,
  speak: vi.fn((u: FakeUtterance) => {
    spoken.push(u);
  }),
  cancel: vi.fn(),
  getVoices: () => [],
};

type Emit = (event: string, data: Record<string, unknown>) => void;

/** Run ask() against a scripted stream; `script` sends events and can inspect speech in between. */
async function askWith(script: (emit: Emit) => void) {
  vi.mocked(streamChat).mockImplementationOnce(async (_body, onEvent) => script(onEvent));
  await ask("weather in vellore");
}

beforeEach(() => {
  spoken.length = 0;
  synth.speak.mockClear();
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  useStore.setState({ connection: "ready", muted: false, phase: "idle", drawer: null, micOn: false });
});

describe("takeSpeakable", () => {
  it("waits until a sentence is finished", () => {
    expect(takeSpeakable("Vellore is 24 degr", 0)).toEqual({ text: "", next: 0 });
  });

  it("returns finished sentences and where to continue", () => {
    const raw = "Vellore is 24 degrees. Rain is lik";
    const first = takeSpeakable(raw, 0);
    expect(first.text).toBe("Vellore is 24 degrees. ");
    expect(takeSpeakable(raw, first.next).text).toBe("");
  });

  it("does not split decimals", () => {
    expect(takeSpeakable("It is 3.5 km away", 0).text).toBe("");
  });

  it("holds back an unfinished code block", () => {
    const raw = "Here it is.\n```python\nprint('hi')\n";
    expect(takeSpeakable(raw, 0).text).toBe("Here it is.\n");
  });
});

describe("speaking while the reply streams", () => {
  it("starts speaking at the first sentence, before the reply is done", async () => {
    let heardBeforeDone = 0;
    await askWith((emit) => {
      emit("meta", { conversation_id: "c1" });
      emit("delta", { text: "Vellore is 24 degrees with drizzle. " });
      emit("delta", { text: "Tomorrow stays warm" });
      heardBeforeDone = spoken.length;
      emit("done", { text: "Vellore is 24 degrees with drizzle. Tomorrow stays warm and humid." });
    });
    expect(heardBeforeDone).toBe(1);
    expect(spoken.map((u) => u.text)).toEqual(["Vellore is 24 degrees with drizzle.", "Tomorrow stays warm and humid."]);
  });

  it("speaks each sentence once, even when tokens split words", async () => {
    await askWith((emit) => {
      emit("meta", { conversation_id: "c1" });
      for (const token of ["It", " is", " sunny.", " Take", " a hat.", " Enjoy", "!"]) emit("delta", { text: token });
      emit("done", { text: "It is sunny. Take a hat. Enjoy!" });
    });
    expect(spoken.map((u) => u.text).join(" ")).toBe("It is sunny. Take a hat. Enjoy!");
  });

  it("goes back to idle after the last sentence finishes", async () => {
    await askWith((emit) => {
      emit("meta", { conversation_id: "c1" });
      emit("delta", { text: "Done. " });
      emit("done", { text: "Done. All good." });
    });
    expect(useStore.getState().phase).toBe("speaking");
    spoken.forEach((u) => u.onend?.());
    expect(useStore.getState().phase).toBe("idle");
  });

  it("stays silent when muted", async () => {
    useStore.setState({ muted: true });
    await askWith((emit) => {
      emit("meta", { conversation_id: "c1" });
      emit("delta", { text: "Hello there. " });
      emit("done", { text: "Hello there." });
    });
    expect(spoken).toHaveLength(0);
  });

  it("still speaks a reply that arrives all at once", async () => {
    await askWith((emit) => {
      emit("meta", { conversation_id: "c1" });
      emit("done", { text: "Short answer." });
    });
    expect(spoken.map((u) => u.text)).toEqual(["Short answer."]);
  });
});

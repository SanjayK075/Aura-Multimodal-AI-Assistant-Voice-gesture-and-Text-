/** Staying useful when the server sleeps, a page breaks, or the computer is slow. */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const config = { version: "1", provider: "gemini", model: "g", demo: false, sample_data: false, max_message_chars: 2000, tools: [] };

vi.mock("../lib/api", () => ({
  HOSTED: true,
  ApiError: class ApiError extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
  api: { config: vi.fn(), health: vi.fn(), tool: vi.fn() },
  streamChat: vi.fn(async () => undefined),
}));

import { ErrorBoundary } from "../components/ErrorBoundary";
import { useTool } from "../components/page/kit";
import { api, ApiError, streamChat } from "../lib/api";
import { ask } from "../lib/assistant";
import { startConnection } from "../lib/connection";
import { SHARPNESS, SharpnessGovernor, targetFps } from "../lib/pace";
import type { ServerConfig } from "../store/types";
import { useStore } from "../store/useStore";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
const asked = () => vi.mocked(streamChat).mock.calls.map(([body]) => body.message);

let stop = () => {};
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  useStore.setState({ connection: "connecting", config: null, muted: true, busy: false, toasts: [] });
});
afterEach(() => {
  stop();
  stop = () => {};
  vi.useRealTimers();
});

describe("a sleeping server", () => {
  it("keeps knocking, says it is connecting rather than broken, then answers the question asked meanwhile", async () => {
    vi.mocked(api.config).mockRejectedValueOnce(new Error("asleep")).mockRejectedValueOnce(new Error("asleep")).mockResolvedValue(config as unknown as ServerConfig);
    stop = startConnection();
    await vi.advanceTimersByTimeAsync(100);
    await ask("weather in Pune");
    expect(asked()).toEqual([]);
    expect(useStore.getState().connection).toBe("connecting");
    await vi.advanceTimersByTimeAsync(6000);
    expect(useStore.getState().connection).toBe("ready");
    expect(asked()).toEqual(["weather in Pune"]);
  });

  it("wakes the server and asks again when it dozed off mid-session", async () => {
    vi.mocked(api.config).mockResolvedValue(config as unknown as ServerConfig);
    useStore.setState({ connection: "ready", config: config as unknown as ServerConfig });
    vi.mocked(streamChat).mockRejectedValueOnce(new ApiError("Can't reach the server.", 0));
    await ask("latest news");
    await vi.advanceTimersByTimeAsync(100);
    expect(asked()).toEqual(["latest news", "latest news"]);
  });

  it("shows which model answered after a switch", async () => {
    useStore.setState({ connection: "ready", config: config as unknown as ServerConfig });
    vi.mocked(streamChat).mockImplementationOnce(async (_body, onEvent) => {
      onEvent("meta", { conversation_id: "c" });
      onEvent("done", { text: "Hi.", provider: "groq", model: "oss" });
    });
    await ask("hello");
    expect(useStore.getState().config).toMatchObject({ provider: "groq", model: "oss" });
  });
});

describe("data shown on pages", () => {
  function Probe() {
    const state = useTool("get_weather", { city: "Vellore" });
    return <p>{state.response?.summary ?? (state.error || "none")}</p>;
  }
  const draw = async () => {
    const box = document.createElement("div");
    const root = createRoot(box);
    await act(async () => root.render(<Probe />));
    return { box, close: () => act(async () => root.unmount()) };
  };

  it("shows the last answer at once on the next visit, even if the server is away", async () => {
    vi.mocked(api.tool).mockResolvedValueOnce({ summary: "27 degrees" } as never);
    const first = await draw();
    expect(first.box.textContent).toBe("27 degrees");
    await first.close();
    vi.mocked(api.tool).mockRejectedValue(new ApiError("Can't reach the server.", 0));
    const second = await draw();
    expect(second.box.textContent).toBe("27 degrees");
    await second.close();
  });

  it("asks again once the server is up", async () => {
    vi.mocked(api.tool).mockRejectedValueOnce(new ApiError("Can't reach the server.", 0)).mockResolvedValue({ summary: "28 degrees" } as never);
    const page = await draw();
    expect(page.box.textContent).toBe("none");
    await act(async () => useStore.setState({ connection: "ready" }));
    expect(page.box.textContent).toBe("28 degrees");
    await page.close();
  });
});

describe("a part that crashes", () => {
  it("is contained, and recovers on another page", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const Broken = ({ bad }: { bad: boolean }) => {
      if (bad) throw new Error("boom");
      return <p>fine</p>;
    };
    const box = document.createElement("div");
    const root = createRoot(box);
    const view = (page: string, bad: boolean) => (
      <ErrorBoundary resetKey={page} fallback={() => <p>sorry</p>}>
        <Broken bad={bad} />
      </ErrorBoundary>
    );
    await act(async () => root.render(view("news", true)));
    expect(box.textContent).toBe("sorry");
    await act(async () => root.render(view("home", false)));
    expect(box.textContent).toBe("fine");
    await act(async () => root.unmount());
    quiet.mockRestore();
  });
});

describe("drawing pace", () => {
  it("draws gently while idle and leaves room for hand tracking", () => {
    expect(targetFps({ moving: true, camera: false })).toBe(60);
    expect(targetFps({ moving: false, camera: false })).toBe(30);
    expect(targetFps({ moving: true, camera: true })).toBeLessThan(60);
  });

  it("lowers the sharpness only on a computer that stays slow, and stops at the lowest", () => {
    const fast = new SharpnessGovernor();
    for (let i = 0; i < 600; i++) fast.add(16.7);
    fast.add(5000); // coming back to a hidden tab is not slowness
    expect(fast.level).toBe(0);
    const slow = new SharpnessGovernor();
    for (let i = 0; i < 600; i++) slow.add(45);
    expect(slow.level).toBe(SHARPNESS.length - 1);
  });
});

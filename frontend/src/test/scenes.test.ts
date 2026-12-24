/** What the 3D scenes are told to show, worked out from live data. */
import { describe, expect, it } from "vitest";

import { stepLayout } from "../lib/deskLayout";
import { handPose } from "../lib/handPose";
import { PAGES } from "../lib/router";
import { skyNow } from "../lib/skyNow";
import { skyline, WEEKS } from "../lib/skyline";
import { columnSide, columnWidth, stageShift } from "../lib/stageLayout";
import type { AgentRun, AgentStep, StepState, WeatherData } from "../store/types";
import { makeHand, type Pose } from "./hands";

const step = (id: string, depends_on: string[] = [], state: StepState = "pending"): AgentStep => ({
  id, tool: "t", label: id, purpose: `Do ${id}`, depends_on, state, attempts: 1, started_ms: 0, duration_ms: state === "done" ? 2000 : null,
  args: {}, summary: "", error: null, source: null, cached: false,
});
const run = (steps: AgentStep[], status: AgentRun["status"] = "running"): AgentRun => ({
  id: "r", task: "t", status, plan: steps.length ? { goal: "g", source: "model", repairs: 0, plan_ms: 1, steps } : null,
  steps: Object.fromEntries(steps.map((s) => [s.id, s])), confirm: null, answer: "", timings: null, latencyMs: null, startedAt: 0, panels: [], error: null,
});

describe("the agent's patch panel", () => {
  it("puts steps that can run together in one column, and waits for them in the next", () => {
    const units = stepLayout(run([step("pune"), step("delhi"), step("compare", ["pune", "delhi"])]));
    expect(units.map((u) => [u.id, u.column, u.row, u.rows])).toEqual([
      ["ask", 0, 0, 1], ["pune", 1, 0, 2], ["delhi", 1, 1, 2], ["compare", 2, 0, 1], ["answer", 3, 0, 1],
    ]);
    expect(units.find((u) => u.id === "answer")!.after).toEqual(["compare"]);
  });
  it("spreads many parallel steps over neighbouring columns instead of one tall one", () => {
    const units = stepLayout(run(["a", "b", "c", "d", "e"].map((id) => step(id))));
    expect(units.map((u) => [u.id, u.column, u.row, u.rows])).toEqual([
      ["ask", 0, 0, 1], ["a", 1, 0, 3], ["b", 1, 1, 3], ["c", 1, 2, 3], ["d", 2, 0, 2], ["e", 2, 1, 2], ["answer", 3, 0, 1],
    ]);
  });
  it("lights lamps as the run moves on", () => {
    const lamps = (r: AgentRun) => Object.fromEntries(stepLayout(r).map((u) => [u.id, u.lamp]));
    expect(lamps(run([], "planning"))).toEqual({ ask: "busy", answer: "off" });
    expect(lamps(run([step("a", [], "running"), step("b", ["a"])]))).toEqual({ ask: "done", a: "busy", b: "off", answer: "off" });
    expect(lamps(run([step("a", [], "done"), step("b", [], "failed")]))).toMatchObject({ a: "done", b: "failed", answer: "busy" });
    expect(lamps(run([step("a", [], "done")], "done")).answer).toBe("done");
  });
  it("copes with a plan that refers to a missing step or to itself, and rests before any task", () => {
    expect(stepLayout(run([step("a", ["gone"]), step("b", ["b"])])).every((u) => Number.isFinite(u.column))).toBe(true);
    expect(stepLayout(null).every((u) => u.lamp === "off")).toBe(true);
  });
});

describe("the hand on Home", () => {
  const pose = (name: Pose) => handPose(makeHand(0.5, 0.4, name), 4 / 3)!;
  it("tells an open hand from a point, a pinch and a fist", () => {
    expect(Math.max(...pose("open").curl)).toBeLessThan(0.3);
    expect(pose("open").thumb).toBeLessThan(0.3);
    expect(pose("point").curl[0]).toBeLessThan(0.25);
    expect(pose("point").curl[1]).toBeGreaterThan(0.5);
    expect(pose("pinch").thumb).toBeGreaterThan(0.9);
    expect(Math.min(...pose("fist").curl)).toBeGreaterThan(0.5);
  });
  it("leans the same way as the hand does in a mirror", () => {
    // Turn the picture a quarter turn: fingers that pointed up now point to the picture's left, the mirror's right.
    const lying = makeHand(0.5, 0.4, "open").map((p) => ({ x: p.y, y: 1 - p.x, z: 0 }));
    expect(pose("open").roll).toBeCloseTo(0, 1);
    expect(handPose(lying, 1)!.roll).toBeCloseTo(-Math.PI / 2, 1);
  });
  it("ignores a hand with points missing", () => {
    expect(handPose([], 1)).toBeNull();
  });
});

describe("the sky on Weather & Air", () => {
  const report = (icon: string, time: string, is_day = true, cloud_cover: number | null = 40) =>
    ({
      current: { icon, time, is_day, temperature: 1, feels_like: 1, humidity: 1, wind: 1, description: "" },
      daily: [{ sunrise: "2026-12-24T06:32", sunset: "2026-12-24T17:58" }],
      hourly: [{ time, temperature: 1, rain_chance: 1, cloud_cover }],
    }) as unknown as WeatherData;
  it("follows the weather and the time of day where the place is", () => {
    expect(skyNow(report("clear", "2026-12-24T12:00"))).toEqual({ look: "clear", cover: 0.4, dark: false });
    expect(skyNow(report("partly", "2026-12-24T17:30")).look).toBe("sunset");
    expect(skyNow(report("clear", "2026-12-24T06:50")).look).toBe("sunset");
    expect(skyNow(report("clear", "2026-12-24T22:00", false)).look).toBe("night");
    expect(skyNow(report("storm", "2026-12-24T17:30")).look).toBe("storm");
    expect(skyNow(report("drizzle", "2026-12-24T22:00", false))).toMatchObject({ look: "rain", dark: true });
    expect(skyNow(report("fog", "2026-12-24T12:00", true, null))).toEqual({ look: "overcast", cover: null, dark: false });
  });
});

describe("the skyline on GitHub", () => {
  const today = new Date(2026, 11, 24); // a Thursday
  it("ends today, with each day in its own place", () => {
    const days = skyline({ "2026-12-24": 5, "2026-12-20": 1, "2025-01-01": 9 }, today);
    expect(days).toHaveLength(WEEKS * 7);
    expect(days.filter((d) => d.count).map((d) => [d.week, d.day, d.count])).toEqual([[WEEKS - 1, 0, 1], [WEEKS - 1, 4, 5]]);
  });
  it("keeps ordinary days visible beside one huge day, and is flat with nothing to show", () => {
    const busy = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`2026-11-${String((i % 30) + 1).padStart(2, "0")}`, 4]));
    const days = skyline({ ...busy, "2026-12-01": 300 }, today);
    expect(days.find((d) => d.count === 4)!.height).toBeGreaterThan(0.5);
    expect(skyline(null, today).every((d) => d.height === 0)).toBe(true);
  });
});

describe("where the scene puts its subject", () => {
  it("keeps it clear of the content column at every window size", () => {
    for (const { id } of PAGES) {
      for (const width of [1100, 1366, 1920, 2560]) {
        const column = columnWidth(id, width);
        const middle = (0.5 + stageShift(id, width).x) * width;
        if (columnSide(id) === "left") expect(middle).toBeGreaterThan(column + 100);
        if (columnSide(id) === "right") expect(middle).toBeLessThan(width - column - 100);
      }
    }
  });
  it("uses the whole width on a phone", () => {
    expect(columnWidth("weather", 390)).toBe(0);
    expect(stageShift("weather", 390).x).toBe(0);
  });
});

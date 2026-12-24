/** Arranges a task's steps on the Agent page's patch panel: one unit a step, further right the later it can start. */
import type { AgentRun, StepState } from "../store/types";

export type Lamp = "off" | "busy" | "done" | "failed";

export interface DeskUnit {
  id: string;
  label: string;
  /** Ids of the units a cable comes from. */
  after: string[];
  column: number;
  /** Place within its column, from the top, and how many share the column (never more than MOST_ROWS). */
  row: number;
  rows: number;
  lamp: Lamp;
  /** Where the needle rests, 0 to 1. */
  reading: number;
}

const LAMP: Record<StepState, Lamp> = {
  pending: "off",
  skipped: "off",
  running: "busy",
  retrying: "busy",
  waiting: "busy",
  done: "done",
  failed: "failed",
  denied: "failed",
};

/** Steps that can run together stand in one column, or in several side by side when there are many. */
const MOST_ROWS = 3;

/** Shown, switched off, before there is a task. */
const RESTING: [string, string, string[]][] = [
  ["ask", "Your request", []],
  ["weather", "Weather", ["ask"]],
  ["news", "News", ["ask"]],
  ["github", "GitHub", ["ask"]],
  ["answer", "Answer", ["weather", "news", "github"]],
];

/** Half scale at two seconds, so quick and slow steps both read clearly. */
const reading = (ms: number | null | undefined) => (ms ? ms / (ms + 2000) : 0);

export function stepLayout(run: AgentRun | null): DeskUnit[] {
  type Draft = Pick<DeskUnit, "id" | "label" | "after" | "lamp" | "reading">;
  let drafts: Draft[];
  if (!run) {
    drafts = RESTING.map(([id, label, after]) => ({ id, label, after, lamp: "off", reading: 0 }));
  } else {
    const steps = run.plan?.steps.map((step) => run.steps[step.id] ?? step) ?? [];
    const known = new Set(steps.map((step) => step.id));
    const middle = steps.map((step): Draft => {
      const after = step.depends_on.filter((id) => known.has(id));
      return {
        id: step.id,
        label: step.purpose || step.label,
        after: after.length ? after : ["ask"],
        lamp: LAMP[step.state],
        reading: reading(step.duration_ms),
      };
    });
    const feeding = new Set(middle.flatMap((step) => step.after));
    const last = middle.filter((step) => !feeding.has(step.id)).map((step) => step.id);
    const working = steps.some((step) => LAMP[step.state] === "busy" || step.state === "pending");
    drafts = [
      { id: "ask", label: "Your request", after: [], lamp: run.status === "planning" ? "busy" : "done", reading: reading(run.timings?.plan_ms) },
      ...middle,
      {
        id: "answer",
        label: "Answer",
        after: last.length ? last : ["ask"],
        lamp:
          run.status === "done"
            ? "done"
            : run.status === "error"
              ? "failed"
              : run.status === "running" && steps.length > 0 && !working
                ? "busy"
                : "off",
        reading: reading(run.timings?.answer_ms),
      },
    ];
  }

  const column = new Map<string, number>();
  const depth = (draft: Draft, seen: string[] = []): number => {
    const found = column.get(draft.id);
    if (found !== undefined) return found;
    if (seen.includes(draft.id)) return 0; // a loop, which the planner should never make
    const before = draft.after.map((id) => drafts.find((d) => d.id === id)).filter((d) => d !== undefined);
    const value = before.length ? Math.max(...before.map((d) => depth(d, [...seen, draft.id]))) + 1 : 0;
    column.set(draft.id, value);
    return value;
  };
  drafts.forEach((draft) => depth(draft));

  const placed: DeskUnit[] = [];
  let next = 0;
  for (let at = 0; at <= Math.max(...column.values()); at++) {
    const together = drafts.filter((draft) => column.get(draft.id) === at);
    if (!together.length) continue;
    const wide = Math.ceil(together.length / MOST_ROWS);
    const rows = Math.ceil(together.length / wide);
    together.forEach((draft, i) => {
      const across = Math.floor(i / rows);
      placed.push({ ...draft, column: next + across, row: i % rows, rows: Math.min(rows, together.length - across * rows) });
    });
    next += wide;
  }
  return placed;
}

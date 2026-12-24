/** Runs the 3D stage: swaps scenes as pages change, and decides when to draw and how sharply. */
import { globeControl } from "../lib/globeControl";
import { SHARPNESS, SharpnessGovernor, targetFps } from "../lib/pace";
import type { PageId } from "../lib/router";
import { stageShift } from "../lib/stageLayout";
import { useStore } from "../store/useStore";
import { Engine, type SceneFactory, type SceneHandle } from "./engine";
import { feed } from "./feed";

const SCENES: Record<PageId, () => Promise<{ default: SceneFactory }>> = {
  home: () => import("./hand"),
  command: () => import("./voice"),
  agent: () => import("./desk"),
  weather: () => import("./sky"),
  earth: () => import("./earth"),
  satellites: () => import("./orbit"),
  map: () => import("./city"),
  news: () => import("./press"),
  github: () => import("./bars"),
  memory: () => import("./neurons"),
};

const still = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export class Runner {
  private readonly engine = new Engine();
  private readonly governor = new SharpnessGovernor();
  private page: PageId | null = null;
  private live: SceneHandle | null = null;
  private wanted = 0;
  private request = 0;
  private time = 0;
  private lastTick = 0;
  private lastDraw = 0;
  private lastMove = -Infinity;
  private drawn = -1;
  private readonly pointer = { x: 0, y: 0 };
  private readonly eased = { x: 0, y: 0 };

  /** `onLost` is called if the browser takes the graphics chip away and doesn't give it back. */
  constructor(
    private readonly host: HTMLElement,
    private readonly onLost: () => void,
  ) {
    const { domElement } = this.engine.renderer;
    host.prepend(domElement);
    domElement.addEventListener("webglcontextlost", this.lost);
    domElement.addEventListener("webglcontextrestored", this.restored);
    window.addEventListener("resize", this.resize);
    window.addEventListener("pointermove", this.move);
    this.request = requestAnimationFrame(this.tick);
  }

  private lostTimer = 0;
  private readonly lost = (event: Event) => {
    event.preventDefault(); // asks the browser to give it back
    this.lostTimer = window.setTimeout(this.onLost, 2500);
  };
  private readonly restored = () => window.clearTimeout(this.lostTimer);

  private readonly move = (event: PointerEvent) => {
    this.pointer.x = (event.clientX / window.innerWidth) * 2 - 1;
    this.pointer.y = 1 - (event.clientY / window.innerHeight) * 2;
    this.lastMove = performance.now();
  };

  private readonly resize = () => {
    if (!this.live || !this.page) return;
    this.engine.sharpness = SHARPNESS[this.governor.level]!;
    this.engine.resize(this.live, window.innerWidth, window.innerHeight, stageShift(this.page, window.innerWidth));
    this.drawn = -1;
  };

  async show(page: PageId): Promise<void> {
    if (page === this.page) return;
    const mine = ++this.wanted;
    this.page = page;
    this.host.dataset.ready = "false";
    try {
      const [{ default: make }] = await Promise.all([SCENES[page](), new Promise((done) => window.setTimeout(done, this.live && !still ? 220 : 0))]);
      if (mine !== this.wanted) return;
      if (this.live) this.engine.release(this.live);
      this.live = null;
      const next = await make(this.engine.load);
      if (mine === this.wanted) await this.engine.prepare(next);
      if (mine !== this.wanted) {
        this.engine.release(next);
        return;
      }
      this.live = next;
      this.time = 0;
      this.resize();
      this.host.dataset.ready = "true";
    } catch (error) {
      console.error("The 3D scene couldn't start.", error); // the page works without it
    }
  }

  private readonly tick = (now: number) => {
    this.request = requestAnimationFrame(this.tick);
    const gap = now - this.lastTick;
    this.lastTick = now;
    if (!this.live || feed.covered) return;
    if (still) {
      if (this.drawn !== feed.revision) this.settle();
      return;
    }
    if (this.governor.add(gap)) this.resize();
    const { cameraOn, phase } = useStore.getState();
    const moving = now - this.lastMove < 1500 || phase !== "idle" || this.time < 3 || (this.page === "earth" && globeControl.moving);
    const since = now - this.lastDraw;
    if (since < 1000 / targetFps({ moving, camera: cameraOn }) - 4) return;
    this.lastDraw = now;
    this.step(Math.min(0.05, since / 1000));
  };

  private step(dt: number): void {
    this.time += dt;
    const k = Math.min(1, dt * 5);
    this.eased.x += (this.pointer.x - this.eased.x) * k;
    this.eased.y += (this.pointer.y - this.eased.y) * k;
    this.live!.tick(this.time, dt, this.eased);
    this.engine.render(this.live!, this.time);
  }

  /** For people who asked for less motion: work out where everything ends up and draw that once. */
  private settle(): void {
    this.drawn = feed.revision;
    for (let i = 0; i < 150; i++) this.live!.tick((this.time += 0.03), 0.03, { x: 0, y: 0 });
    this.engine.render(this.live!, 0);
  }

  dispose(): void {
    this.wanted += 1;
    cancelAnimationFrame(this.request);
    window.clearTimeout(this.lostTimer);
    window.removeEventListener("resize", this.resize);
    window.removeEventListener("pointermove", this.move);
    const { domElement } = this.engine.renderer;
    domElement.removeEventListener("webglcontextlost", this.lost);
    domElement.removeEventListener("webglcontextrestored", this.restored);
    if (this.live) this.engine.release(this.live);
    this.engine.dispose();
    domElement.remove();
  }
}

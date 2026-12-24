/**
 * Agent: a patch panel. Every step of the task is a unit with a meter and a lamp,
 * and a cable runs from each step to the ones that wait for it. A meter lights up
 * and its needle moves while that step is working.
 */
import * as THREE from "three";

import { stepLayout, type DeskUnit, type Lamp } from "../lib/deskLayout";
import { damp, keyLight, random, rimLight, smooth, solid, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

const UNIT = { width: 1.9, height: 1.42 };
const PITCH = { x: 2.75, y: 1.62 };
/** The space the whole panel is scaled to fit. */
const ROOM = { width: 5.3, height: 3.9 };
const LAMPS: Record<Lamp, THREE.Color> = {
  off: new THREE.Color("#1a0d06"),
  busy: new THREE.Color("#ff8a2a").multiplyScalar(5),
  done: new THREE.Color("#39d98a").multiplyScalar(2.2),
  failed: new THREE.Color("#ff2f2f").multiplyScalar(4),
};
const CABLES = ["#17181a", "#7d2a17", "#b8a981", "#23384a"];

function plateShape(width: number, height: number, radius: number, depth: number): THREE.BufferGeometry {
  const outline = new THREE.Shape();
  const [x, y] = [width / 2 - radius, height / 2 - radius];
  [
    [x, y],
    [-x, y],
    [-x, -y],
    [x, -y],
  ].forEach(([cx, cy], i) => outline.absarc(cx!, cy!, radius, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2));
  return new THREE.ExtrudeGeometry(outline, { depth, bevelSize: 0.014, bevelThickness: 0.014, bevelSegments: 3, curveSegments: 8 }).translate(
    0,
    0,
    -depth,
  );
}

function drawing(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d")!);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** The meter's face: a printed scale on cream card. */
function dialFace(): THREE.CanvasTexture {
  return drawing(512, 256, (g) => {
    g.fillStyle = "#e9dcbc";
    g.fillRect(0, 0, 512, 256);
    g.translate(256, 262);
    for (let i = 0; i <= 20; i++) {
      const a = -Math.PI / 2 + (i / 20 - 0.5) * 1.5;
      const long = i % 5 === 0;
      g.strokeStyle = i > 15 ? "#a8321c" : "#1d1a14";
      g.lineWidth = long ? 5 : 2.5;
      g.beginPath();
      g.moveTo(Math.cos(a) * 176, Math.sin(a) * 176);
      g.lineTo(Math.cos(a) * (long ? 206 : 194), Math.sin(a) * (long ? 206 : 194));
      g.stroke();
    }
    g.lineWidth = 7;
    g.strokeStyle = "#a8321c";
    g.beginPath();
    g.arc(0, 0, 174, -Math.PI / 2 + 0.375, -Math.PI / 2 + 0.75);
    g.stroke();
    g.strokeStyle = "#1d1a14";
    g.lineWidth = 2.5;
    g.beginPath();
    g.arc(0, 0, 174, -Math.PI / 2 - 0.75, -Math.PI / 2 + 0.375);
    g.stroke();
  });
}

/** Up to two lines of text, as if engraved and filled with paint. */
function engraving(text: string): THREE.CanvasTexture {
  return drawing(768, 192, (g) => {
    g.fillStyle = "#e8e4da";
    g.textAlign = "center";
    g.textBaseline = "middle";
    const lines = [""];
    g.font = '600 62px "Hanken Grotesk Variable", sans-serif';
    for (const word of text.split(/\s+/)) {
      const line = `${lines[lines.length - 1]} ${word}`.trim();
      if (g.measureText(line).width <= 730 || !lines[lines.length - 1]) lines[lines.length - 1] = line;
      else if (lines.length < 2) lines.push(word);
      else {
        lines[1] = `${lines[1]}…`;
        break;
      }
    }
    lines.forEach((line, i) => g.fillText(line, 384, 96 + (i - (lines.length - 1) / 2) * 72, 740));
  });
}

interface Built {
  unit: DeskUnit;
  needle: THREE.Object3D;
  dial: THREE.MeshStandardMaterial;
  lamp: THREE.MeshPhysicalMaterial;
  level: number;
  warmth: number;
  seed: number;
}

export default async function desk(load: Loaders): Promise<SceneHandle> {
  const [env, grain] = await Promise.all([
    load.env("warehouse"),
    load.texture("grain.webp", { repeat: 1 }),
    document.fonts?.load('600 62px "Hanken Grotesk Variable"'),
  ]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 60);
  scene.environment = env;
  scene.environmentIntensity = 0.8;
  scene.background = new THREE.Color("#0b0c0e");

  const metal = (color: string, roughness: number, dents = 0.05) =>
    new THREE.MeshPhysicalMaterial({ color, metalness: 0.9, roughness, normalMap: grain, normalScale: new THREE.Vector2(dents, dents) });
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(40, 26), new THREE.MeshPhysicalMaterial({ color: "#1b1e22", metalness: 0.7, roughness: 0.48 }));
  wall.position.z = -0.24;
  wall.receiveShadow = true;
  const rack = new THREE.Group();
  scene.add(wall, rack);
  keyLight(scene, "#ffe8cc", 4.2, [-4, 5, 6], 5);
  rimLight(scene, "#8fb8ff", 1.5, [6, -1, 4]);

  let built: Built[] = [];
  let cables: THREE.Object3D[] = [];
  let signature = "";
  let builtAt = 0;

  const clear = () => {
    rack.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.geometry.dispose();
      const material = o.material as THREE.MeshStandardMaterial;
      if (material.map instanceof THREE.CanvasTexture) material.map.dispose();
      material.dispose();
    });
    rack.clear();
  };

  const build = (units: DeskUnit[]) => {
    clear();
    const columns = Math.max(...units.map((unit) => unit.column)) + 1;
    const rows = Math.max(...units.map((unit) => unit.rows));
    const place = (unit: DeskUnit) => new THREE.Vector3((unit.column - (columns - 1) / 2) * PITCH.x, ((unit.rows - 1) / 2 - unit.row) * PITCH.y, 0);
    const width = (columns - 1) * PITCH.x + UNIT.width;
    const height = (rows - 1) * PITCH.y + UNIT.height;
    rack.scale.setScalar(Math.min(1.15, ROOM.width / width, ROOM.height / height));

    const add = (parent: THREE.Object3D, mesh: THREE.Mesh, x: number, y: number, z: number) => {
      mesh.position.set(x, y, z);
      parent.add(mesh);
      return mesh;
    };
    const plate = metal("#4a4f55", 0.42);
    const bright = metal("#b9bdc2", 0.24, 0.02);
    const black = new THREE.MeshPhysicalMaterial({ color: "#08090a", roughness: 0.35, clearcoat: 0.6 });
    const glass = new THREE.MeshPhysicalMaterial({ color: "#ffffff", roughness: 0.03, transparent: true, opacity: 0.09, clearcoat: 1 });
    const face = dialFace();

    built = units.map((unit, i) => {
      const group = new THREE.Group();
      group.position.copy(place(unit));
      rack.add(group);
      add(group, solid(plateShape(UNIT.width, UNIT.height, 0.06, 0.12), plate), 0, 0, 0);
      for (const x of [-1, 1]) {
        for (const y of [-1, 1]) {
          const [sx, sy] = [x * (UNIT.width / 2 - 0.1), y * (UNIT.height / 2 - 0.1)];
          add(group, solid(new THREE.CylinderGeometry(0.045, 0.05, 0.03, 28).rotateX(Math.PI / 2), bright), sx, sy, 0.02);
          const slot = add(group, new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.012, 0.004), black), sx, sy, 0.036);
          slot.rotation.z = i * 1.3 + x + y * 2;
        }
      }
      // Meter: frame, printed face, needle and glass.
      add(group, solid(plateShape(1.26, 0.7, 0.06, 0.05), black), 0, 0.2, 0.07);
      const dial = new THREE.MeshStandardMaterial({
        map: face,
        emissiveMap: face,
        emissive: "#ff9d45",
        emissiveIntensity: 0,
        roughness: 0.8,
        color: "#b5ab96",
      });
      add(group, new THREE.Mesh(new THREE.PlaneGeometry(1.14, 0.57), dial), 0, 0.2, 0.09);
      const needle = new THREE.Group();
      needle.position.set(0, -0.09, 0.1);
      const pointer = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.46, 0.004), new THREE.MeshStandardMaterial({ color: "#120f0b", roughness: 0.5 }));
      pointer.position.y = 0.23;
      pointer.castShadow = true;
      needle.add(pointer);
      group.add(needle);
      add(
        group,
        solid(new THREE.CylinderGeometry(0.075, 0.075, 0.03, 32, 1, false, -Math.PI / 2, Math.PI).rotateX(Math.PI / 2), black),
        0,
        -0.095,
        0.11,
      );
      add(group, new THREE.Mesh(new THREE.PlaneGeometry(1.14, 0.57), glass), 0, 0.2, 0.125);

      const words = new THREE.Mesh(
        new THREE.PlaneGeometry(1.08, 0.27),
        new THREE.MeshStandardMaterial({
          map: engraving(unit.label),
          transparent: true,
          roughness: 0.7,
          emissive: "#ffffff",
          emissiveIntensity: 0.05,
        }),
      );
      add(group, words, 0, -0.33, 0.018);
      // Lamp under a jewelled lens, and a socket at each side for the cables.
      const lamp = new THREE.MeshPhysicalMaterial({ color: "#2a1208", roughness: 0.18, clearcoat: 1, emissive: "#000000" });
      add(group, solid(new THREE.CylinderGeometry(0.062, 0.07, 0.05, 32).rotateX(Math.PI / 2), bright), 0, -0.585, 0.03);
      add(
        group,
        new THREE.Mesh(new THREE.SphereGeometry(0.046, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(Math.PI / 2), lamp),
        0,
        -0.585,
        0.052,
      );
      for (const x of [-1, 1]) {
        add(group, solid(new THREE.TorusGeometry(0.075, 0.024, 14, 36), bright), x * 0.74, -0.33, 0.03);
        add(group, new THREE.Mesh(new THREE.CircleGeometry(0.065, 28), black), x * 0.74, -0.33, 0.02);
      }
      return { unit, needle, dial, lamp, level: 0, warmth: 0, seed: i * 1.7 };
    });

    const r = random(19);
    const byId = new Map(units.map((unit) => [unit.id, unit]));
    let n = 0;
    cables = units.flatMap((unit) =>
      unit.after.flatMap((id) => {
        const source = byId.get(id);
        if (!source) return [];
        const from = place(source).add(new THREE.Vector3(0.74, -0.33, 0));
        const to = place(unit).add(new THREE.Vector3(-0.74, -0.33, 0));
        const color = CABLES[n++ % CABLES.length]!;
        const sag = 0.24 + from.distanceTo(to) * 0.13 + r() * 0.16;
        const out = (p: THREE.Vector3, z: number) => p.clone().setZ(z);
        const path = new THREE.CatmullRomCurve3([
          out(from, 0.14),
          out(from, 0.42),
          from
            .clone()
            .lerp(to, 0.22)
            .add(new THREE.Vector3(0, -sag * 0.75, 0.52)),
          from
            .clone()
            .lerp(to, 0.5)
            .add(new THREE.Vector3(0, -sag, 0.46 + r() * 0.14)),
          from
            .clone()
            .lerp(to, 0.78)
            .add(new THREE.Vector3(0, -sag * 0.75, 0.52)),
          out(to, 0.42),
          out(to, 0.14),
        ]);
        const cable = new THREE.Group();
        const rubber = new THREE.MeshPhysicalMaterial({
          color,
          roughness: 0.52,
          clearcoat: 0.25,
          clearcoatRoughness: 0.5,
          normalMap: grain,
          normalScale: new THREE.Vector2(0.1, 0.1),
        });
        cable.add(solid(new THREE.TubeGeometry(path, 90, 0.036, 14), rubber));
        for (const end of [from, to]) {
          add(cable, solid(new THREE.CylinderGeometry(0.058, 0.066, 0.2, 28).rotateX(Math.PI / 2), black), end.x, end.y, 0.2);
          add(cable, solid(new THREE.CylinderGeometry(0.044, 0.058, 0.09, 24).rotateX(Math.PI / 2), rubber), end.x, end.y, 0.34);
          add(cable, solid(new THREE.CylinderGeometry(0.03, 0.03, 0.1, 20).rotateX(Math.PI / 2), bright), end.x, end.y, 0.06);
        }
        rack.add(cable);
        return [cable];
      }),
    );
  };

  let x = 0;
  let y = 0;
  return {
    scene,
    camera,
    look: { focus: 11, aperture: 6, glow: 0.16, cut: 1.3, exposure: 1.2, vignette: 0.45 },
    tick(t, dt, p) {
      const units = stepLayout(feed.run);
      const next = JSON.stringify(units.map((unit) => [unit.id, unit.label, unit.after]));
      if (next !== signature) {
        signature = next;
        builtAt = t;
        build(units);
      }
      units.forEach((unit, i) => {
        const b = built[i]!;
        const busy = unit.lamp === "busy";
        // Working: the needle hunts about. Finished: it rests at how long the step took.
        const swing = busy ? 0.55 + 0.22 * Math.sin(t * 3.1 + b.seed) + 0.13 * Math.sin(t * 7.7 + b.seed * 2) : unit.reading;
        b.level = damp(b.level, swing, busy ? 7 : 3, dt);
        b.warmth = damp(b.warmth, busy ? 1 : unit.lamp === "off" ? 0.05 : 0.34, 5, dt);
        b.needle.rotation.z = 0.75 - b.level * 1.5;
        b.dial.emissiveIntensity = b.warmth * 1.15;
        b.lamp.emissive.lerp(LAMPS[unit.lamp], 1 - Math.exp(-dt * 8));
      });
      // Cables are pushed in one after another when a plan arrives.
      cables.forEach((cable, i) => {
        const k = smooth(0, 1, (t - builtAt - 0.25 - i * 0.12) * 2.6);
        cable.visible = k > 0.01;
        cable.position.z = (1 - k) * 0.9;
      });
      x = damp(x, p.x, 2, dt);
      y = damp(y, p.y, 2, dt);
      camera.position.set(-2.6 + x * 1.8 + Math.sin(t * 0.2) * 0.25, -1.3 + y * 1.2, 10.7);
      camera.lookAt(0, -0.05, 0);
    },
  };
}

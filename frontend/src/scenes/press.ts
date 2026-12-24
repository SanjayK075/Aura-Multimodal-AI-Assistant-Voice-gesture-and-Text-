/** News & Search: a paper web running through the steel rollers of a press, printed with the live headlines. */
import * as THREE from "three";

import { backdrop, damp, keyLight, rimLight, solid, type Loaders, type SceneHandle } from "./engine";
import { feed, type Paper } from "./feed";

const PAGE = { width: 1536, height: 2048 };
const INK = "#17150f";
const SERIF = 'Georgia, "Times New Roman", "Noto Serif", serif';
const WEB = 3;
/** Length of paper one page takes up. */
const PAGE_LENGTH = WEB * (PAGE.height / PAGE.width);
const SPEED = 0.5;

/** The rollers the paper runs over, seen from the side: distance, height, radius, and which way they turn. */
const ROLLERS: [number, number, number, 1 | -1][] = [
  [-7.5, 1.1, 0.3, 1],
  [-4.4, 1.9, 0.34, 1],
  [-3.2, -1.5, 0.42, -1],
  [-1.9, 1.75, 0.42, 1],
  [0.55, -1.72, 0.5, -1],
  [-2.6, -3.6, 0.4, 1],
  [-7, -3.8, 0.3, 1],
];

// ---- typesetting ---------------------------------------------------------------------

/** Sets text to a width and returns how many lines it took. */
function setType(g: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, size: number, most: number, weight = 700): number {
  g.font = `${weight} ${size}px ${SERIF}`;
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && g.measureText(`${line} ${word}`).width > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  const shown = lines.slice(0, most);
  if (lines.length > most) shown[most - 1] = `${shown[most - 1]}…`;
  shown.forEach((l, i) => g.fillText(l, x, y + i * size * 1.08, width));
  return shown.length;
}

/** A photograph as newsprint: dots that grow where the picture is dark. */
function halftone(
  g: CanvasRenderingContext2D,
  photo: CanvasImageSource & { width: number; height: number },
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext("2d")!;
  c.filter = "grayscale(1) contrast(1.35) brightness(1.25)";
  c.drawImage(photo, photo.width * 0.62, photo.height * 0.24, photo.width * 0.17, photo.height * 0.21, 0, 0, width, height);
  const { data } = c.getImageData(0, 0, width, height);
  for (let j = 0; j < height; j += 5) {
    for (let i = (j / 5) % 2 ? 2 : 0; i < width; i += 5) {
      const dark = 1 - data[(j * width + i) * 4]! / 255;
      g.beginPath();
      g.arc(x + i, y + j, Math.sqrt(dark) * 3.1, 0, 7);
      g.fill();
    }
  }
}

function printPage(canvas: HTMLCanvasElement, paper: Paper | null, photo: CanvasImageSource & { width: number; height: number }): void {
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = "#e6e0d3";
  g.fillRect(0, 0, PAGE.width, PAGE.height);
  g.fillStyle = INK;
  g.textBaseline = "alphabetic";
  g.textAlign = "center";
  g.font = `700 190px ${SERIF}`;
  g.fillText("The Aura Daily", PAGE.width / 2, 230, PAGE.width - 150);
  g.font = `400 28px ${SERIF}`;
  const today = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  g.fillText(paper ? `${today}   |   ${paper.edition}` : today, PAGE.width / 2, 292);
  g.textAlign = "left";
  g.fillRect(70, 312, PAGE.width - 140, 4);
  g.fillRect(70, 322, PAGE.width - 140, 1);

  const stories = paper?.headlines ?? [];
  const [lead, second, third, ...rest] = stories;
  if (lead) setType(g, lead.title, 70, 420, 920, 80, 3);
  halftone(g, photo, 70, 660, 920, 560);
  g.font = `400 21px ${SERIF}`;
  g.fillText("The subcontinent from orbit. Picture: NASA.", 70, 1250);
  g.fillRect(1020, 350, 1.5, 1640);

  // Everything printed is a real headline. When there are few, the columns repeat them.
  const brief = (story: Paper["headlines"][number], x: number, y: number, width: number, size: number, most: number) => {
    const lines = setType(g, story.title, x, y, width, size, most);
    g.font = `400 20px ${SERIF}`;
    const end = y + lines * size * 1.08;
    g.fillText(story.source, x, end + 2, width);
    g.fillRect(x, end + 24, width, 1);
    return end + 24 + size * 1.25;
  };
  let y = 405;
  for (const story of [second, third, ...rest.slice(0, 4)]) if (story && y < 1800) y = brief(story, 1050, y, 420, y < 900 ? 46 : 36, 4);
  const fill = rest.length ? rest : stories;
  let next = Math.min(4, Math.max(0, fill.length - 1));
  for (let column = 0; column < 3 && fill.length; column++) {
    y = 1320;
    while (y < 1900) y = brief(fill[next++ % fill.length]!, 70 + column * 313, y, 288, 30, 4);
  }

  // Newsprint is never one flat colour.
  const picture = g.getImageData(0, 0, PAGE.width, PAGE.height);
  for (let i = 0; i < picture.data.length; i += 4) {
    const speck = (Math.random() - 0.5) * 16;
    for (let c = 0; c < 3; c++) picture.data[i + c]! += speck;
  }
  g.putImageData(picture, 0, 0);
}

// ---- the paper's path ------------------------------------------------------------------

/** Follows the paper round each roller and straight across to the next. */
function paperPath(): [number, number][] {
  interface Stop {
    x: number;
    y: number;
    radius: number;
    turn: 1 | -1;
    arrive?: number;
    leave?: number;
  }
  const stops: Stop[] = ROLLERS.map(([x, y, radius, turn]) => ({ x, y, radius, turn }));
  for (let i = 0; i < stops.length - 1; i++) {
    const [a, b] = [stops[i]!, stops[i + 1]!];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const normal = Math.atan2(dy, dx) + Math.asin((a.turn * a.radius - b.turn * b.radius) / Math.hypot(dx, dy)) + Math.PI / 2;
    a.leave = normal + (a.turn > 0 ? 0 : Math.PI);
    b.arrive = normal + (b.turn > 0 ? 0 : Math.PI);
  }
  const on = (s: Stop, angle: number): [number, number] => [s.x + Math.cos(angle) * s.radius, s.y + Math.sin(angle) * s.radius];
  const points: [number, number][] = [];
  stops.forEach((s, i) => {
    if (s.arrive !== undefined && s.leave !== undefined) {
      let sweep = (s.leave - s.arrive) % (Math.PI * 2);
      if (s.turn > 0 && sweep > 0) sweep -= Math.PI * 2;
      if (s.turn < 0 && sweep < 0) sweep += Math.PI * 2;
      if (Math.abs(sweep) > Math.PI * 1.6) sweep += s.turn * Math.PI * 2;
      for (let k = 0; k <= 24; k++) points.push(on(s, s.arrive + (sweep * k) / 24));
    }
    const next = stops[i + 1];
    if (s.leave === undefined || next?.arrive === undefined) return;
    const [from, to] = [on(s, s.leave), on(next, next.arrive)];
    for (let k = i === 0 ? 0 : 1; k < 16; k++) points.push([from[0] + ((to[0] - from[0]) * k) / 16, from[1] + ((to[1] - from[1]) * k) / 16]);
  });
  return points;
}

function paperGeometry(): THREE.BufferGeometry {
  const across = 6;
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const path = paperPath();
  let length = 0;
  path.forEach(([z, y], i) => {
    const before = path[i - 1];
    if (before) length += Math.hypot(z - before[0], y - before[1]);
    for (let s = 0; s <= across; s++) {
      position.push((s / across - 0.5) * WEB, y, z);
      uv.push(s / across, -length / PAGE_LENGTH);
      if (i && s) {
        const a = i * (across + 1) + s;
        const b = a - across - 1;
        index.push(b - 1, a - 1, a, b - 1, a, b);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

export default async function press(load: Loaders): Promise<SceneHandle> {
  const [env, crease, grain, photo] = await Promise.all([
    load.env("warehouse"),
    load.texture("crumple.webp"),
    load.texture("grain.webp", { repeat: 2 }),
    load.texture("earth-day.webp", { color: true }),
  ]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 80);
  scene.environment = env;
  scene.environmentIntensity = 0.55;
  scene.background = backdrop("#77797a", "#232527", 0.4, 0.3);

  const canvas = document.createElement("canvas");
  canvas.width = PAGE.width;
  canvas.height = PAGE.height;
  const print = new THREE.CanvasTexture(canvas);
  print.colorSpace = THREE.SRGBColorSpace;
  print.wrapS = print.wrapT = THREE.RepeatWrapping;
  print.anisotropy = 16;
  const web = solid(
    paperGeometry(),
    new THREE.MeshPhysicalMaterial({
      map: print,
      side: THREE.DoubleSide,
      roughness: 0.86,
      sheen: 0.3,
      normalMap: crease,
      normalScale: new THREE.Vector2(0.12, 0.12),
    }),
  );
  scene.add(web);

  const finish = (color: string, metalness: number, roughness: number, dents: number) =>
    new THREE.MeshPhysicalMaterial({ color, metalness, roughness, normalMap: grain, normalScale: new THREE.Vector2(dents, dents) });
  const steel = finish("#a4a8ac", 1, 0.24, 0.06);
  const rubber = finish("#141517", 0, 0.6, 0.2);
  const paint = finish("#2b3a3f", 0.35, 0.42, 0);
  const roller = (radius: number, length: number, material: THREE.Material, x: number, y: number, z: number) => {
    const mesh = solid(new THREE.CylinderGeometry(radius, radius, length, 72).rotateZ(Math.PI / 2), material);
    mesh.position.set(x, y, z);
    scene.add(mesh);
    return mesh;
  };
  const turning = ROLLERS.map(([z, y, radius, turn], i) => {
    roller(radius * 0.42, 4.3, steel, 0, y, z);
    for (const x of [-1.86, 1.86]) roller(radius * 0.72, 0.14, steel, x, y, z);
    return { mesh: roller(radius - 0.012, 3.5, i % 2 ? steel : rubber, 0, y, z), radius, turn };
  });
  for (const x of [-2.15, 2.15]) {
    const side = solid(new THREE.BoxGeometry(0.16, 9, 9.4), paint);
    side.position.set(x, -1.2, -4.9);
    scene.add(side);
  }
  keyLight(scene, "#fff0d8", 3.6, [-4, 7, 6], 6);
  rimLight(scene, "#a9c7e6", 1.1, [6, 2, 4]);

  const centre = new THREE.Vector3(0, -0.05, -1);
  camera.position.set(3.4, 1.6, 10.2);
  let printed: Paper | null | undefined; // undefined until the first page is printed
  let run = 0;
  return {
    scene,
    camera,
    look: { focus: 10.8, aperture: 8, glow: 0.08, cut: 1.3 },
    tick(t, dt, p) {
      let speed = SPEED;
      if (printed !== feed.paper) {
        printed = feed.paper;
        printPage(canvas, feed.paper, photo.image as HTMLImageElement);
        print.needsUpdate = true;
      }
      if (t < 1.2) speed += (1.2 - t) * 4; // the press runs down to reading speed as the page opens
      run += dt * speed;
      print.offset.y = (run / PAGE_LENGTH) % 1;
      turning.forEach(({ mesh, radius, turn }) => (mesh.rotation.x = (turn * run) / radius));
      camera.position.x = damp(camera.position.x, 3.4 + p.x * 2, 2, dt);
      camera.position.y = damp(camera.position.y, 1.6 + p.y * 1.2, 2, dt);
      camera.lookAt(centre);
    },
  };
}

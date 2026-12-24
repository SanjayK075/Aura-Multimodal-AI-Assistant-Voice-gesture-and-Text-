/**
 * Memory: branching nerve cells with impulses running along them. A cell fires for
 * each thing Aura remembers, and goes quiet when that memory is deleted.
 */
import * as THREE from "three";

import { damp, random, rimLight, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

/** Position, and size of the cell body. The first ones are nearest and light up first. */
const CELLS: [number, number, number, number][] = [
  [1.1, 0.25, 0, 0.36],
  [-0.9, -1.75, -1.4, 0.26],
  [-1.9, 1.35, -2.4, 0.3],
  [3.6, -1.3, -2.8, 0.32],
  [0.4, 2.8, -5.5, 0.32],
  [3.3, 1.9, -4.6, 0.36],
  [-4, -0.5, -5, 0.34],
  [2.4, -0.4, 2.7, 0.2],
];

// vA.x is the distance from the cell body along its branches, vA.y which cell it is.
const IMPULSES = `
  float on = vA.y < 8.0?lit[int(vA.y + 0.5)]:0.0;
  float per = 3.6 + mod(vA.y * 1.37, 1.9), ph = mod(t + vA.y * 1.7, per), hd = (ph-0.55) * 2.1, dd = vA.x - hd;
  float pu = exp(-dd * dd * 22.0) + 0.4 * exp(-max(-dd, 0.0) * 2.2) * step(dd, 0.0) * exp(-ph * 0.7);
  pu *= step(0.35, vA.x + 0.1) * smoothstep(6.0, 3.0, vA.x);
  float so = exp(-pow((ph-0.4) * 3.2, 2.0)) * exp(-vA.x * 2.4);
  float fr = pow(1.0-abs(dot(normalize(vNormal), normalize(vViewPosition))), 2.4);
  totalEmissiveRadiance += vec3(0.12, 0.34, 0.75) * fr * 0.75 + vec3(0.05, 0.08, 0.2) * 0.35 + vec3(0.10, 0.05, 0.02) * max(on - 1.0, 0.0) * 2.0+(vec3(1.0, 0.42, 0.12) * pu * 2.6 + vec3(1.0, 0.5, 0.2) * so * 1.5) * on;
  totalEmissiveRadiance *= 0.4 + 0.6 * min(on, 1.0);`;

/** Grows the cells into one mesh. */
class Tissue {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly paths: number[] = [];
  private readonly index: number[] = [];
  private readonly r = random(41);

  private jitter(): THREE.Vector3 {
    return new THREE.Vector3(this.r() - 0.5, this.r() - 0.5, this.r() - 0.5);
  }

  private vertex(p: THREE.Vector3, n: THREE.Vector3, u: number, v: number, path: number, cell: number): void {
    this.positions.push(p.x, p.y, p.z);
    this.normals.push(n.x, n.y, n.z);
    this.uvs.push(u, v);
    this.paths.push(path, cell);
  }

  /** A slightly lumpy tube along some points. Returns how far its end is from the cell body. */
  private tube(points: THREE.Vector3[], radii: number[], from: number, cell: number): number {
    const sides = 9;
    const base = this.positions.length / 3;
    const across = new THREE.Vector3(0, 1, 0);
    let path = from;
    points.forEach((point, i) => {
      const along = (points[i + 1] ?? point)
        .clone()
        .sub(points[i - 1] ?? point)
        .normalize();
      if (i) path += point.distanceTo(points[i - 1]!);
      across.addScaledVector(along, -across.dot(along)); // carried along, so the tube never twists
      if (across.lengthSq() < 1e-4) across.set(along.y, -along.x, 0.1);
      across.normalize();
      const other = along.clone().cross(across);
      const radius = radii[i]! * (1 + 0.16 * Math.sin(i * 1.9 + cell * 3) + (this.r() - 0.5) * 0.14);
      for (let k = 0; k <= sides; k++) {
        const a = (k / sides) * Math.PI * 2;
        const out = across.clone().multiplyScalar(Math.cos(a)).addScaledVector(other, Math.sin(a));
        this.vertex(point.clone().addScaledVector(out, radius), out, k / sides, path * 1.5, path, cell);
        if (i && k) {
          const q = base + i * (sides + 1) + k;
          this.index.push(q - 1, q - sides - 2, q, q, q - sides - 2, q - sides - 1);
        }
      }
    });
    return path;
  }

  private branch(start: THREE.Vector3, heading: THREE.Vector3, radius: number, reach: number, splits: number, from: number, cell: number): void {
    const count = Math.max(6, Math.round(reach * 9));
    const points = [start.clone()];
    const radii = [radius];
    const way = heading.clone();
    for (let i = 1; i <= count; i++) {
      way.addScaledVector(this.jitter(), 0.42).normalize();
      points.push(points[i - 1]!.clone().addScaledVector(way, reach / count));
      radii.push(radius * (1 - 0.5 * (i / count)));
    }
    if (!splits) radii[count] = 0.002;
    const end = this.tube(points, radii, from, cell);
    if (!splits) return;
    const forks = this.r() < 0.3 ? 3 : 2;
    for (let i = 0; i < forks; i++) {
      const turn = way.clone().addScaledVector(this.jitter(), 1.35).normalize();
      this.branch(points[count]!, turn, radii[count]! * 0.86, reach * (0.62 + this.r() * 0.3), splits - 1, end, cell);
    }
    if (this.r() < 0.6) {
      const middle = Math.floor(count * 0.55);
      const turn = way.clone().addScaledVector(this.jitter(), 2).normalize();
      this.branch(points[middle]!, turn, radii[middle]! * 0.55, reach * 0.6, Math.max(0, splits - 2), from + (end - from) * 0.55, cell);
    }
  }

  add([x, y, z, size]: [number, number, number, number], cell: number): void {
    const centre = new THREE.Vector3(x, y, z);
    const arms = 6 + Math.floor(this.r() * 3);
    const headings = Array.from({ length: arms }, (_, i) => {
      const up = 1 - (2 * (i + 0.5)) / arms;
      const q = Math.sqrt(1 - up * up);
      const a = i * 2.4 + cell;
      return new THREE.Vector3(Math.cos(a) * q, up, Math.sin(a) * q * 0.8).addScaledVector(this.jitter(), 0.4).normalize();
    });
    // The body: a ball drawn out towards each arm.
    const ball = new THREE.SphereGeometry(1, 72, 54);
    const at = ball.getAttribute("position");
    const v = new THREE.Vector3();
    for (let i = 0; i < at.count; i++) {
      v.fromBufferAttribute(at, i).normalize();
      const pull = headings.reduce((sum, h) => sum + Math.exp((v.dot(h) - 1) * 13), 0);
      const radius = size * (0.82 + pull * 0.62 + 0.05 * Math.sin(v.x * 7 + cell) * Math.sin(v.y * 6 + v.z * 5));
      at.setXYZ(i, v.x * radius, v.y * radius, v.z * radius);
    }
    ball.computeVertexNormals();
    const base = this.positions.length / 3;
    const n = new THREE.Vector3();
    for (let i = 0; i < at.count; i++) {
      v.fromBufferAttribute(at, i).add(centre);
      n.fromBufferAttribute(ball.getAttribute("normal"), i);
      this.vertex(v, n, ball.getAttribute("uv").getX(i) * 2, ball.getAttribute("uv").getY(i), 0, cell);
    }
    for (let i = 0; i < ball.getIndex()!.count; i++) this.index.push(base + ball.getIndex()!.getX(i));
    ball.dispose();
    headings.forEach((h, i) => {
      const from = centre.clone().addScaledVector(h, size * 1.18);
      this.branch(from, h, size * (i ? 0.24 : 0.32), i ? 1.15 + this.r() * 0.6 : 2.2, cell === 7 ? 2 : 3, size, cell);
    });
  }

  geometry(): THREE.BufferGeometry {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    geometry.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(this.uvs, 2));
    geometry.setAttribute("path", new THREE.Float32BufferAttribute(this.paths, 2));
    geometry.setIndex(this.index);
    return geometry;
  }
}

export default async function neurons(load: Loaders): Promise<SceneHandle> {
  const [env, grain] = await Promise.all([load.env("night"), load.texture("grain.webp", { repeat: 3 })]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 60);
  camera.position.set(0.6, 0.1, 7.4);
  scene.background = new THREE.Color("#050a14");
  scene.fog = new THREE.FogExp2("#060d1a", 0.085);
  scene.environment = env;
  scene.environmentIntensity = 0.5;

  const tissue = new Tissue();
  CELLS.forEach((cell, i) => tissue.add(cell, i));
  const lit = CELLS.map(() => 0);
  const u = { t: { value: 0 }, lit: { value: lit } };
  const material = new THREE.MeshPhysicalMaterial({
    color: "#5d6f9c",
    roughness: 0.42,
    clearcoat: 0.6,
    clearcoatRoughness: 0.3,
    normalMap: grain,
    normalScale: new THREE.Vector2(0.5, 0.5),
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `attribute vec2 path; varying vec2 vA;\n${shader.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\nvA = path;")}`;
    shader.fragmentShader = `varying vec2 vA; uniform float t; uniform float lit[${CELLS.length}];\n${shader.fragmentShader.replace("#include <emissivemap_fragment>", IMPULSES)}`;
  };
  const cells = new THREE.Mesh(tissue.geometry(), material);

  const r = random(8);
  const specks = Array.from({ length: 260 }, () => [(r() - 0.5) * 12, (r() - 0.5) * 8, (r() - 0.6) * 10]).flat();
  const dust = new THREE.Points(
    new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(specks, 3)),
    new THREE.PointsMaterial({ color: "#6f93d6", size: 0.022, transparent: true, opacity: 0.6 }),
  );
  scene.add(cells, dust);
  rimLight(scene, "#cfe0ff", 2.4, [-3, 5, 3]);
  rimLight(scene, "#7a4bd0", 2.6, [4, -3, -2]);

  /** Which memory each cell stands for. A memory keeps its cell until it is deleted. */
  const owners: (number | null)[] = CELLS.map(() => null);
  return {
    scene,
    camera,
    look: { focus: 6.9, aperture: 5.5, glow: 0.22, cut: 0.9, exposure: 1.1, vignette: 0.5 },
    tick(t, dt, p) {
      const { memories, memoryHover } = feed;
      owners.forEach((id, i) => {
        if (id !== null && !memories.includes(id)) owners[i] = null;
      });
      for (const id of memories) {
        const free = owners.indexOf(null);
        if (free < 0) break;
        if (!owners.includes(id)) owners[free] = id;
      }
      owners.forEach((id, i) => (lit[i] = damp(lit[i]!, id === null ? 0 : id === memoryHover ? 2.6 : 1, 3, dt)));
      u.t.value = t;
      cells.rotation.y = damp(cells.rotation.y, p.x * 0.35 + Math.sin(t * 0.12) * 0.16, 1.5, dt);
      cells.rotation.x = damp(cells.rotation.x, -p.y * 0.2, 1.5, dt);
      dust.rotation.y = t * 0.008;
      dust.position.y = Math.sin(t * 0.2) * 0.1;
    },
  };
}

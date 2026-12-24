/** Street Map: a dense city at dusk, with lit offices and moving traffic. When the real map is ready, it dives in. */
import * as THREE from "three";

import { DIVE_MS } from "../lib/stageLayout";
import { damp, random, smooth, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

const LOT = 1.5;
const STREET = 0.62;
const AVENUE = 1.25;
const BLOCKS = 26;
const HAZE = 0.0205;

const DUSK = `
  varying vec3 d;
  void main() {
    vec3 n = normalize(d);
    float h = n.y;
    vec3 c = mix(vec3(0.09, 0.105, 0.16), vec3(0.42, 0.2, 0.12), exp(-abs(h-0.02) * 13.0) * (0.55 + 0.45 * dot(normalize(n.xz), vec2(0.25, -0.97))));
    c = mix(c, vec3(0.02, 0.035, 0.085), smoothstep(0.05, 0.5, h));
    c = mix(vec3(0.068, 0.078, 0.133), c, smoothstep(-0.03, 0.06, h));
    gl_FragColor = vec4(c, 1.0);
  }`;

const TRAFFIC_VERTEX = `
  attribute vec3 road;
  varying vec2 q;
  varying vec3 rd;
  varying float z;
  void main() {
    q = vec2(position.x, position.z);
    rd = road;
    vec4 p = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    z = -p.z;
    gl_Position = projectionMatrix * p;
  }`;

// Head and tail lights in lanes, plus pools of light from the street lamps.
const TRAFFIC = `
  varying vec2 q;
  varying vec3 rd;
  varying float z;
  uniform float t;
  float h(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  void main() {
    float side = sign(q.x), lanes = rd.y > 1.0?2.0:1.0;
    float a = abs(q.x) * 2.0*lanes;
    float ln = floor(a);
    vec3 c = vec3(0.0);
    float sp = (1.5 + 0.5 * h(vec2(rd.x, ln))) * side;
    float y = q.y + t * sp;
    float cell = floor(y / 1.1);
    float k = step(rd.y > 1.0?0.34:0.62, h(vec2(cell, rd.x * 3.0+ln + side)));
    float f = (fract(y / 1.1) - 0.5) * 1.1;
    f += (h(vec2(cell, rd.x)) - 0.5) * 0.5;
    float w = abs(fract(a) - 0.5) / lanes * rd.y * 0.5;
    float two = exp(-pow((w-0.035) / 0.013, 2.0));
    float body = exp(-pow(f * (side > 0.0?9.0:11.0), 2.0)) + 0.28 * exp(-abs(f) * 3.0);
    c += (side > 0.0?vec3(1.0, 0.86, 0.66) * 2.6:vec3(1.0, 0.07, 0.03) * 1.9) * k * two * body;
    c += (side > 0.0?vec3(1.0, 0.8, 0.55):vec3(0.6, 0.05, 0.02)) * k * exp(-f * f * 9.0) * 0.05;
    float lamp = fract(q.y / 1.6);
    c += vec3(1.0, 0.55, 0.22) * (0.05 + 0.13 * exp(-pow((lamp-0.5) * 4.0, 2.0)) * smoothstep(0.2, 0.5, abs(q.x)));
    gl_FragColor = vec4(c * exp(-pow(z*${HAZE}, 2.0) * 1.0), 1.0);
  }`;

// Windows, worked out from where on the wall a pixel is. Far away they blend into an average glow.
const WALLS = `
  #include <color_fragment>
  winE = vec3(0.0);
  float kind = fract(vK * 7.31);
  vec3 wall = mix(vec3(0.10, 0.105, 0.12), mix(vec3(0.24, 0.2, 0.17), vec3(0.16, 0.18, 0.21), step(0.5, kind)), fract(vK * 3.7));
  if(vK >= 0.0 && abs(vO.y) < 0.5) {
    float along = abs(vO.x) > 0.5?vL.z + vS.z * 0.5:vL.x + vS.x * 0.5;
    vec2 cs = kind > 0.62?vec2(0.055, 0.085):vec2(0.085, 0.095);
    vec2 q = vec2(along, vL.y) / cs, id = floor(q), f = fract(q), fw = fwidth(q);
    float m = smoothstep(0.12 - fw.x, 0.12 + fw.x, f.x) * smoothstep(0.12 - fw.x, 0.12 + fw.x, 1.0-f.x) * smoothstep(0.2 - fw.y, 0.2 + fw.y, f.y) * smoothstep(0.12 - fw.y, 0.12 + fw.y, 1.0-f.y);
    float far = clamp(max(fw.x, fw.y) * 1.1-0.25, 0.0, 1.0);
    float face = vO.x * 3.0+vO.z * 7.0;
    float fl = hh(vec3(id.y, vK * 91.0, face)), on = step(hh(vec3(id, vK * 57.0+face)), fl > 0.9?0.8:0.05 + 0.24 * fract(vK * 13.0));
    float w = hh(vec3(id.yx, vK * 17.0));
    vec3 lc = mix(vec3(1.0, 0.62, 0.28), vec3(1.0, 0.86, 0.66), w);
    lc = mix(lc, vec3(0.62, 0.8, 1.0), step(0.86, fract(vK * 23.0)));
    float avg = 0.2 * 0.6;
    winE = lc * mix(m * on * (0.35 + 0.9 * w * w), avg * 0.42, far) * 1.5;
    wall = mix(wall, vec3(0.02, 0.026, 0.036), mix(m, 0.55, far));
  } else if(vO.y > 0.5)wall *= 0.55;
  diffuseColor.rgb = wall * (0.55 + 0.45 * smoothstep(0.0, 0.5, vL.y));`;

interface Block {
  x: number;
  z: number;
  width: number;
  depth: number;
  bottom: number;
  height: number;
  /** Picks the building's look. Below zero means no windows. */
  seed: number;
}

interface Strip {
  start: number;
  size: number;
  /** Width of the road after it. */
  road: number;
}

function strips(r: () => number): Strip[] {
  const out: Strip[] = [];
  let at = 0;
  for (let i = 0; i < BLOCKS; i++) {
    const size = LOT * (0.85 + r() * 0.5);
    const road = i % 5 === 4 ? AVENUE : STREET;
    out.push({ start: at, size, road });
    at += size + road;
  }
  return out.map((strip) => ({ ...strip, start: strip.start - at / 2 }));
}

/** Three clusters of towers, falling away to low blocks. */
const tallest = (x: number, z: number) =>
  0.7 +
  9.5 * Math.exp(-((x - 3) ** 2 + (z + 7) ** 2) / 70) +
  5.5 * Math.exp(-((x + 11) ** 2 + (z + 16) ** 2) / 60) +
  4 * Math.exp(-((x - 16) ** 2 + (z + 20) ** 2) / 90);

function buildings(columns: Strip[], rows: Strip[], r: () => number): Block[] {
  const out: Block[] = [];
  for (const column of columns) {
    for (const row of rows) {
      const split = r() < 0.55 ? 2 : 1;
      for (let i = 0; i < split; i++) {
        for (let j = 0; j < split; j++) {
          const width = (column.size / split) * (0.86 + r() * 0.1);
          const depth = (row.size / split) * (0.86 + r() * 0.1);
          const x = column.start + (i + 0.5) * (column.size / split);
          const z = row.start + (j + 0.5) * (row.size / split);
          const seed = r();
          let height = tallest(x, z) * (0.3 + r() * r() * 1.15) + 0.35;
          out.push({ x, z, width, depth, bottom: 0, height, seed });
          if (height > 2.4 && r() < 0.75) {
            const narrower = 0.55 + r() * 0.25;
            const top = height * (0.12 + r() * 0.35);
            out.push({ x, z, width: width * narrower, depth: depth * narrower, bottom: height, height: top, seed: seed + 0.13 });
            height += top;
            if (r() < 0.4) out.push({ x, z, width: 0.03, depth: 0.03, bottom: height, height: 0.5 + r() * 0.8, seed: -1 }); // a mast
          }
          if (r() < 0.8) {
            const plant = { width: width * 0.25, depth: depth * 0.2, height: 0.09 }; // machinery on the roof
            out.push({ x: x + (r() - 0.5) * width * 0.4, z: z + (r() - 0.5) * depth * 0.4, bottom: height, seed: -1, ...plant });
          }
        }
      }
    }
  }
  return out;
}

function wallMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.15 });
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute float seed; varying vec3 vL, vS, vO; varying float vK;\n${shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
      vS = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
      vL = position * vS; vO = normal; vK = seed;`,
    )}`;
    shader.fragmentShader = `varying vec3 vL, vS, vO; varying float vK; vec3 winE;
      float hh(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
      ${shader.fragmentShader
        .replace("#include <color_fragment>", WALLS)
        .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance += winE;")}`;
  };
  return material;
}

export default async function city(load: Loaders): Promise<SceneHandle> {
  const [env, grain] = await Promise.all([load.env("sunset"), load.texture("grain.webp", { repeat: 60 })]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.5, 260);
  scene.environment = env;
  scene.environmentIntensity = 0.3;
  scene.fog = new THREE.FogExp2("#4a4f66", HAZE);
  scene.add(
    new THREE.Mesh(
      new THREE.SphereGeometry(200, 48, 32),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: "varying vec3 d; void main() { d = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: DUSK,
      }),
    ),
  );

  const r = random(77);
  const columns = strips(r);
  const rows = strips(r);
  const place = new THREE.Object3D();
  const blocks = buildings(columns, rows, r);
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  box.setAttribute("seed", new THREE.InstancedBufferAttribute(new Float32Array(blocks.map((b) => b.seed)), 1));
  const towers = new THREE.InstancedMesh(box, wallMaterial(), blocks.length);
  blocks.forEach((b, i) => {
    place.position.set(b.x, b.bottom, b.z);
    place.scale.set(b.width, b.height, b.depth);
    place.updateMatrix();
    towers.setMatrixAt(i, place.matrix);
  });
  towers.frustumCulled = false;

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(400, 400),
    new THREE.MeshStandardMaterial({ color: "#15161a", roughness: 0.45, metalness: 0.2, normalMap: grain, normalScale: new THREE.Vector2(0.3, 0.3) }),
  );
  ground.rotation.x = -Math.PI / 2;

  const roads = [columns, rows].flatMap((list, turn) =>
    list.map((s, i) => ({ at: s.start + s.size + s.road / 2, turn, width: s.road, id: i * 1.7 + turn * 40 })),
  );
  const u = { t: { value: 0 } };
  const lane = new THREE.PlaneGeometry(1, 70).rotateX(-Math.PI / 2);
  lane.setAttribute("road", new THREE.InstancedBufferAttribute(new Float32Array(roads.flatMap(({ id, width }) => [id, width, 0])), 3));
  const traffic = new THREE.InstancedMesh(
    lane,
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: u,
      vertexShader: TRAFFIC_VERTEX,
      fragmentShader: TRAFFIC,
    }),
    roads.length,
  );
  roads.forEach(({ at, turn, width }, i) => {
    place.position.set(turn ? 0 : at, 0.012 + turn * 0.004, turn ? at : 0);
    place.rotation.set(0, turn ? Math.PI / 2 : 0, 0);
    place.scale.set(width * 0.92, 1, 1);
    place.updateMatrix();
    traffic.setMatrixAt(i, place.matrix);
  });
  traffic.frustumCulled = false;
  const sun = new THREE.DirectionalLight("#ff9a62", 1.5);
  sun.position.set(30, 9, -60);
  scene.add(towers, ground, traffic, sun, new THREE.HemisphereLight("#7f9ad0", "#2a1d18", 0.75));

  const centre = new THREE.Vector3(1, 2.3, -7);
  const look = { focus: 27, aperture: 13, glow: 0.2, cut: 0.9, exposure: 1.25 };
  let x = 0;
  let y = 0;
  return {
    scene,
    camera,
    look,
    tick(t, dt, p) {
      u.t.value = t;
      x = damp(x, p.x, 1.6, dt);
      y = damp(y, p.y, 1.6, dt);
      const dive = feed.mapReadyAt === null ? 0 : smooth(0, 1, (performance.now() - feed.mapReadyAt) / DIVE_MS) ** 1.6;
      const a = 0.25 + t * 0.012 + x * 0.3;
      const away = 26 * (1 - dive * 0.86);
      camera.position.set(centre.x + Math.sin(a) * away, (8.2 + y * 3) * (1 + dive * 0.7), centre.z + Math.cos(a) * away);
      camera.lookAt(centre.x, centre.y * (1 - dive), centre.z);
      look.focus = away + 1;
    },
  };
}

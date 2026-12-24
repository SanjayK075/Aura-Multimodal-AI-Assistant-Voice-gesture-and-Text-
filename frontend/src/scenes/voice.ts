/** Command: ferrofluid, the black magnetic liquid that spikes with sound. Here the sound is you and Aura talking. */
import * as THREE from "three";

import { useStore } from "../store/useStore";
import { backdrop, damp, keyLight, solid, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

const SPIKES = 110;

/** Where a point on the resting ball ends up. Each spike is a peak centred on one of the `sites`. */
const SURFACE = `
  uniform vec4 sites[${SPIKES}];
  uniform float t, wob;
  vec3 at(vec3 q) {
    float s = 0.0;
    for(int i = 0;i<${SPIKES};i++) {
      float d = dot(q, sites[i].xyz);
      if(d < 0.78)continue;
      float a = sqrt(max(2.0-2.0*d, 0.0) + 0.0009) - 0.03;
      float h = sites[i].w * exp(-9.5 * a);
      h *= h;
      s += h * h * h;
    }
    float w = wob * (sin(q.x * 2.3 + t * 1.3) * sin(q.y * 2.1 - t) + 0.6 * sin(q.z * 3.1 + t * 1.7));
    vec3 o = q * (1.12 + w + pow(s, 1.0/6.0));
    o.y = max(o.y, -1.02 + 0.05 * (o.x * o.x + o.z * o.z));
    return o;
  }
`;

const NORMAL = `
  vec3 q0 = normalize(position), ta = normalize(abs(q0.y) < 0.99?cross(q0, vec3(0.0, 1.0, 0.0)):vec3(1.0, 0.0, 0.0)), tb = cross(q0, ta), p0 = at(q0);
  vec3 objectNormal = normalize(cross(at(normalize(q0 + ta * 0.008)) - p0, at(normalize(q0 + tb * 0.008)) - p0));
  if(dot(objectNormal, q0) < 0.0)objectNormal = -objectNormal;`;

type Mode = "idle" | "listening" | "thinking" | "speaking";

function currentMode(): Mode {
  const { phase, micOn } = useStore.getState();
  if (phase === "speaking") return "speaking";
  if (phase === "thinking" || phase === "tool" || phase === "answering") return "thinking";
  return micOn ? "listening" : "idle";
}

export default async function voice(load: Loaders): Promise<SceneHandle> {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 60);
  camera.position.set(0, 2.1, 14);
  camera.lookAt(0, -0.12, 0);
  scene.environment = await load.env("studio");
  scene.environmentIntensity = 1.15;
  scene.background = backdrop("#d9d4cc", "#8d8780", 0.5, 0.4);

  // Spread evenly over the ball. The fourth number is how far that spike sticks out right now.
  const sites = Array.from({ length: SPIKES }, (_, i) => {
    const y = 1 - (2 * (i + 0.5)) / SPIKES;
    const r = Math.sqrt(1 - y * y);
    const a = i * 2.39996;
    return new THREE.Vector4(Math.cos(a) * r, y, Math.sin(a) * r, 0);
  });
  const u = { sites: { value: sites }, t: { value: 0 }, wob: { value: 0.05 } };
  const bend = <T extends THREE.Material>(material: T): T => {
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, u);
      shader.vertexShader =
        SURFACE +
        shader.vertexShader
          .replace("#include <beginnormal_vertex>", NORMAL)
          .replace("#include <begin_vertex>", "vec3 transformed = at(normalize(position));");
    };
    return material;
  };
  const fluid = solid(
    new THREE.SphereGeometry(1, 360, 240),
    bend(new THREE.MeshPhysicalMaterial({ color: "#050506", metalness: 0.7, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.04 })),
  );
  fluid.customDepthMaterial = bend(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  fluid.frustumCulled = false;

  const steel = new THREE.MeshPhysicalMaterial({ color: "#b9bcc0", metalness: 1, roughness: 0.36, envMapIntensity: 0.55 });
  const outline = [
    [0, -1.02],
    [1.75, -1.02],
    [1.85, -0.94],
    [1.93, -0.94],
    [1.98, -1],
    [1.98, -1.3],
    [1.9, -1.38],
    [0, -1.38],
  ];
  const dish = solid(
    new THREE.LatheGeometry(
      outline.map(([x, y]) => new THREE.Vector2(x, y)),
      160,
    ),
    steel,
  );
  const pool = new THREE.Mesh(
    new THREE.CircleGeometry(1.76, 120),
    new THREE.MeshPhysicalMaterial({ color: "#020203", metalness: 0, roughness: 0.04, envMapIntensity: 0.6 }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = -0.985;
  pool.receiveShadow = true;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), new THREE.ShadowMaterial({ opacity: 0.38 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.38;
  floor.receiveShadow = true;
  scene.add(fluid, dish, pool, floor);

  keyLight(scene, "#ffffff", 3, [-3, 7, 3], 3.6);
  const warm = new THREE.PointLight("#ff7a3c", 40, 14);
  warm.position.set(3.4, 0.6, -2.4);
  scene.add(warm);

  let level = 0.1;
  const facing = new THREE.Vector3();
  return {
    scene,
    camera,
    look: { focus: 13.4, aperture: 3.4, glow: 0.1, cut: 1.6, exposure: 0.95 },
    tick(t, dt, p) {
      const mode = currentMode();
      const quiet = (performance.now() - feed.wordAt) / 1000;
      const word = Math.exp(-quiet * 5); // 1 the moment a word is heard or spoken, then fading
      // Some voices don't report each word; give those a natural rhythm instead.
      const spoken = quiet < 1.5 ? word : Math.abs(Math.sin(t * 4.3) * Math.sin(t * 1.9 + 1));
      const want = { idle: 0.03, listening: 0.24 + word * 0.45, thinking: 0.4, speaking: 0.42 + spoken * 0.5 }[mode];
      level = damp(level, want, 7, dt);
      u.t.value = t;
      u.wob.value = damp(u.wob.value, mode === "idle" ? 0.045 : 0.025, 2, dt);
      facing.set(p.x * 1.5 + Math.sin(t * 0.5) * 0.5, 0.75 + p.y * 0.8, 1.1).normalize();
      sites.forEach((s, i) => {
        const flutter = 0.65 + 0.35 * (0.55 + 0.45 * Math.sin(t * (2.2 + (i % 7) * 0.55) + i * 1.7));
        // Thinking sends a wave round the ball; otherwise the side towards the pointer reaches out most.
        const pull =
          mode === "thinking"
            ? 0.5 + 0.5 * Math.sin(Math.atan2(s.z, s.x) * 2 - t * 3.2 + s.y * 3)
            : 0.35 + 0.65 * Math.max(0, s.x * facing.x + s.y * facing.y + s.z * facing.z);
        s.w = damp(s.w, level * pull * flutter * (s.y < -0.55 ? 0.25 : 1), 9, dt);
      });
      fluid.rotation.y = Math.sin(t * 0.15) * 0.2;
    },
  };
}

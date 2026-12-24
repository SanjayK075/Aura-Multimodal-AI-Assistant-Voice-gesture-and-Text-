/** GitHub: a year of commits as anodised metal pins rising out of a machined block, one pin a day. */
import * as THREE from "three";

import { skyline, WEEKS } from "../lib/skyline";
import { damp, keyLight, rimLight, smooth, solid, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

const GAP = 0.2;
const WIDTH = 0.172;
/** Bare metal for a day with nothing, then greens for busier days. */
const COLORS = ["#3a3e40", "#1f4a38", "#1f6e49", "#2c9a60", "#7fe0a4"].map((hex) => new THREE.Color(hex));

/** A square bar with softened edges, standing below the surface so it can slide up. */
function pinShape(): THREE.BufferGeometry {
  const radius = 0.022;
  const k = WIDTH / 2 - radius;
  const outline = new THREE.Shape();
  [
    [k, k],
    [-k, k],
    [-k, -k],
    [k, -k],
  ].forEach(([x, y], i) => outline.absarc(x!, y!, radius, (i * Math.PI) / 2, ((i + 1) * Math.PI) / 2));
  const geometry = new THREE.ExtrudeGeometry(outline, { depth: 2.2, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 3, curveSegments: 5 });
  return geometry.rotateX(-Math.PI / 2).translate(0, -2.2, 0);
}

export default async function bars(load: Loaders): Promise<SceneHandle> {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 60);
  scene.environment = await load.env("studio");
  scene.environmentIntensity = 0.55;
  scene.background = new THREE.Color("#0a0d0c");
  scene.fog = new THREE.Fog("#0a0d0c", 11, 24);

  const pins = new THREE.InstancedMesh(
    pinShape(),
    new THREE.MeshPhysicalMaterial({ metalness: 1, roughness: 0.34, clearcoat: 0.25, clearcoatRoughness: 0.5 }),
    WEEKS * 7,
  );
  pins.castShadow = pins.receiveShadow = true;
  pins.frustumCulled = false;
  const block = solid(
    new THREE.BoxGeometry(WEEKS * GAP + 0.7, 0.5, 7 * GAP + 0.7),
    new THREE.MeshPhysicalMaterial({ color: "#1a1c1d", metalness: 1, roughness: 0.38 }),
  );
  block.position.y = -0.25;
  const table = new THREE.Mesh(
    new THREE.PlaneGeometry(60, 60),
    new THREE.MeshPhysicalMaterial({ color: "#040505", roughness: 0.75, envMapIntensity: 0.08, specularIntensity: 0.08 }),
  );
  table.rotation.x = -Math.PI / 2;
  table.position.y = -0.5;
  table.receiveShadow = true;
  scene.add(pins, block, table);
  keyLight(scene, "#fff2e0", 3.2, [-5, 5.5, 2.5], 6.2);
  rimLight(scene, "#bfe4ff", 0.9, [6, 2.4, -5]);
  const glow = new THREE.PointLight("#ff7a3c", 14, 7);
  glow.position.set(4, 1.6, 2.2);
  scene.add(glow);

  let shown: typeof feed.commits | undefined;
  let days = skyline(null);
  let since = 0;
  const heights = new Float32Array(WEEKS * 7);
  const matrix = new THREE.Matrix4();
  const centre = new THREE.Vector3(1.4, 0.12, 0); // the recent end of the year gets the best view
  let leanX = 0;
  let leanY = 0;
  return {
    scene,
    camera,
    look: { focus: 8, aperture: 7.5, glow: 0.12, cut: 1.2, exposure: 1.05, vignette: 0.45 },
    tick(t, dt, p) {
      if (shown !== feed.commits) {
        shown = feed.commits;
        days = skyline(shown);
        days.forEach((d, i) => pins.setColorAt(i, COLORS[d.level]!));
        if (pins.instanceColor) pins.instanceColor.needsUpdate = true;
        since = t;
      }
      days.forEach((d, i) => {
        const x = (d.week - WEEKS / 2 + 0.5) * GAP;
        const arrived = smooth(0, 1, (t - since - d.week * 0.045) * 1.3); // the year fills in from the left
        const ripple = Math.exp(-((x - p.x * 3.5) ** 2) * 1.2) * 0.07 + Math.sin(t * 1.1 - x * 1.6) * 0.012;
        const height = d.count ? (0.1 + d.height * 1.1) * arrived + ripple : 0.012;
        heights[i] = damp(heights[i]!, height, 9, dt);
        pins.setMatrixAt(i, matrix.makeTranslation(x, heights[i]!, (d.day - 3) * GAP));
      });
      pins.instanceMatrix.needsUpdate = true;
      leanX = damp(leanX, p.x, 2, dt);
      leanY = damp(leanY, p.y, 2, dt);
      const a = 0.5 + Math.sin(t * 0.1) * 0.1 + leanX * 0.25;
      camera.position.set(centre.x + Math.sin(a) * 8, 3.3 + leanY * 0.9, centre.z + Math.cos(a) * 8);
      camera.lookAt(centre);
    },
  };
}

/**
 * Home: a hand cast in graphite, marked with the 21 points Aura tracks. With the
 * camera on it copies the hand in front of it; otherwise it runs through the gestures.
 * Model: "generic-hand" from WebXR Input Profiles (MIT licence).
 */
import * as THREE from "three";

import { backdrop, damp, keyLight, rimLight, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

const FINGERS = ["index-finger", "middle-finger", "ring-finger", "pinky-finger"];
const JOINTS = ["metacarpal", "phalanx-proximal", "phalanx-intermediate", "phalanx-distal", "tip"];
const THUMB = ["thumb-metacarpal", "thumb-phalanx-proximal", "thumb-phalanx-distal", "thumb-tip"];
/** Radians each finger joint turns when the finger is fully curled. */
const CURL = [1.15, 1.35, 0.8];
/** The thumb turned to meet the index finger, found by searching for the closest natural pose. */
const PINCH = { bend: [-0.498, -0.329, -0.269], turn: 0.087, twist: -0.052 };

type Shape = [number, number, number, number, number];
/** Index to little finger, then the thumb. */
const POSES: Record<"open" | "pinch" | "point", Shape> = {
  open: [0.02, 0, 0.02, 0.06, 0],
  pinch: [0.673, 0.28, 0.2, 0.16, 1],
  point: [0.02, 1, 1, 1, 0.75],
};

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

export default async function hand(load: Loaders): Promise<SceneHandle> {
  const [file, env, skin] = await Promise.all([load.model("hand.glb"), load.env("studio"), load.texture("skin.webp", { repeat: 11 })]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 60);
  camera.position.z = 9.8;
  scene.environment = env;
  scene.environmentIntensity = 0.75;
  scene.background = backdrop("#c9d9e4", "#6d8798");

  const model = file.scene;
  const flip = new THREE.Group().add(model);
  const rig = new THREE.Group().add(flip);
  scene.add(rig);

  // The file lists every bone side by side. Join them up, so bending a knuckle moves the whole finger.
  const bones = new Map<string, THREE.Object3D>();
  let mesh: THREE.SkinnedMesh | null = null;
  model.traverse((part) => {
    if (part instanceof THREE.SkinnedMesh) mesh = part;
    else if (part.name) bones.set(part.name, part);
  });
  const bone = (name: string) => bones.get(name)!;
  model.updateMatrixWorld(true);
  const wrist = bone("wrist");
  const fingers = FINGERS.map((finger) => JOINTS.map((joint) => bone(`${finger}-${joint}`)));
  const thumb = THUMB.map(bone);
  for (const chain of [...fingers, thumb]) chain.reduce((parent, child) => (parent.attach(child), child), wrist);
  const rest = new Map([...fingers.flat(), ...thumb].map((b) => [b, b.quaternion.clone()]));

  const surface = mesh! as THREE.SkinnedMesh;
  surface.geometry = refine(refine(surface.geometry));
  surface.frustumCulled = false;
  surface.castShadow = surface.receiveShadow = true;
  surface.material = new THREE.MeshPhysicalMaterial({
    color: "#23272b",
    metalness: 0.55,
    roughness: 0.5,
    clearcoat: 0.35,
    clearcoatRoughness: 0.42,
    normalMap: skin,
    normalScale: new THREE.Vector2(0.1, 0.1),
  });

  // Stand it upright, centred.
  model.scale.setScalar(16);
  model.updateMatrixWorld(true);
  const from = wrist.getWorldPosition(new THREE.Vector3());
  const to = fingers[1]![4]!.getWorldPosition(new THREE.Vector3());
  const upright = new THREE.Group().add(model);
  flip.add(upright);
  upright.quaternion.setFromUnitVectors(to.clone().sub(from).normalize(), Y);
  model.position.copy(from).add(to).multiplyScalar(-0.5);

  keyLight(scene, "#fff4e6", 2.6, [-3, 5, 5], 3);
  rimLight(scene, "#ff8a4a", 5, [4, 1.5, -3]);
  rimLight(scene, "#bfe2ff", 3.2, [-5, 2, -3]);

  // The tracked points, drawn on top.
  const tracked = [wrist, ...thumb, ...fingers.flatMap((f) => f.slice(1))];
  const links: [number, number][] = [
    [5, 9],
    [9, 13],
    [13, 17],
  ];
  for (let f = 0; f < 5; f++) for (let i = 0; i < 4; i++) links.push([i ? f * 4 + i : 0, f * 4 + i + 1]);
  const dots = new THREE.InstancedMesh(
    new THREE.SphereGeometry(0.026, 16, 12),
    new THREE.MeshBasicMaterial({ color: new THREE.Color("#ff6b2c").multiplyScalar(2.4), depthTest: false, transparent: true }),
    tracked.length,
  );
  const lines = new THREE.LineSegments(
    new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array(links.length * 6), 3)),
    new THREE.LineBasicMaterial({ color: "#ffb48c", transparent: true, opacity: 0.55, depthTest: false }),
  );
  dots.frustumCulled = lines.frustumCulled = false;
  lines.renderOrder = 2;
  dots.renderOrder = 3;
  scene.add(lines, dots);

  const shape: Shape = [0, 0, 0, 0, 0];
  const q = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  const points = tracked.map(() => new THREE.Vector3());
  let side = 1;

  return {
    scene,
    camera,
    look: { focus: 9.6, aperture: 2.2, glow: 0.16, cut: 1.1, vignette: 0.35 },
    tick(t, dt, p) {
      const seen = feed.hand && performance.now() - feed.hand.at < 400 ? feed.hand.pose : null;
      const beat = t % 8;
      const shown = beat < 2.4 ? "open" : beat < 5.4 ? "pinch" : "point";
      const want: Shape = seen ? [...seen.curl, seen.thumb] : POSES[shown];
      want.forEach((value, i) => (shape[i] = damp(shape[i]!, value, seen ? 16 : 5.5, dt)));

      fingers.forEach((finger, f) =>
        finger.slice(1, 4).forEach((b, k) => {
          const breath = seen ? 0 : Math.sin(t * 1.1 + f * 0.7) * 0.018;
          b.quaternion.copy(rest.get(b)!).multiply(q.setFromAxisAngle(X, -(shape[f]! * CURL[k]! + breath)));
        }),
      );
      thumb.slice(0, 3).forEach((b, k) => {
        b.quaternion.copy(rest.get(b)!).multiply(q.setFromAxisAngle(X, shape[4] * PINCH.bend[k]!));
        if (k === 0) b.quaternion.multiply(q.setFromAxisAngle(Y, shape[4] * PINCH.turn)).multiply(q.setFromAxisAngle(Z, shape[4] * PINCH.twist));
      });

      if (seen?.thumbSide) side = seen.thumbSide === "left" ? 1 : -1;
      else if (!seen) side = 1;
      flip.scale.x = side; // the model is a right hand; a left one is its mirror image
      const lean = seen
        ? { x: seen.pitch * 0.6, y: seen.yaw * 0.8, z: seen.roll, px: seen.x * 0.7, py: seen.y * 0.5, speed: 12 }
        : {
            x: -p.y * 0.35,
            y: (shown === "pinch" ? 0.95 : 0.35) + p.x * 0.7 + Math.sin(t * 0.35) * 0.12,
            z: Math.sin(t * 0.5) * 0.03,
            px: 0,
            py: Math.sin(t * 0.8) * 0.03,
            speed: 2.4,
          };
      rig.rotation.x = damp(rig.rotation.x, lean.x, lean.speed, dt);
      rig.rotation.y = damp(rig.rotation.y, lean.y, lean.speed, dt);
      rig.rotation.z = damp(rig.rotation.z, lean.z, lean.speed, dt);
      rig.position.x = damp(rig.position.x, lean.px, lean.speed, dt);
      rig.position.y = damp(rig.position.y, lean.py, lean.speed, dt);

      rig.updateMatrixWorld(true);
      tracked.forEach((b, i) => dots.setMatrixAt(i, matrix.makeTranslation(b.getWorldPosition(points[i]!))));
      const line = lines.geometry.attributes.position as THREE.BufferAttribute;
      links.forEach(([a, b], i) => {
        line.setXYZ(i * 2, ...points[a]!.toArray());
        line.setXYZ(i * 2 + 1, ...points[b]!.toArray());
      });
      dots.instanceMatrix.needsUpdate = line.needsUpdate = true;
    },
  };
}

/**
 * Splits every triangle in four, rounding as it goes (Phong tessellation) and blending
 * the bone weights, so a small model gets a smooth outline.
 */
function refine(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const read = (name: string, size: number) => {
    const attribute = source.getAttribute(name);
    const out: number[] = [];
    for (let i = 0; i < attribute.count; i++) for (let c = 0; c < size; c++) out.push(attribute.getComponent(i, c));
    return out;
  };
  const position = read("position", 3);
  const normal = read("normal", 3);
  const uv = read("uv", 2);
  const skinIndex = read("skinIndex", 4);
  const skinWeight = read("skinWeight", 4);
  const middles = new Map<string, number>();

  const middle = (a: number, b: number): number => {
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    const found = middles.get(key);
    if (found !== undefined) return found;
    const id = position.length / 3;
    const mid = [0, 1, 2].map((c) => (position[a * 3 + c]! + position[b * 3 + c]!) / 2);
    const curved = [0, 0, 0];
    for (const end of [a, b]) {
      const lift = mid.reduce((sum, m, c) => sum + (m - position[end * 3 + c]!) * normal[end * 3 + c]!, 0);
      mid.forEach((m, c) => (curved[c]! += (m - lift * normal[end * 3 + c]!) / 2));
    }
    mid.forEach((m, c) => position.push(m * 0.35 + curved[c]! * 0.65));
    const n = [0, 1, 2].map((c) => normal[a * 3 + c]! + normal[b * 3 + c]!);
    const size = Math.hypot(...n) || 1;
    normal.push(...n.map((v) => v / size));
    uv.push((uv[a * 2]! + uv[b * 2]!) / 2, (uv[a * 2 + 1]! + uv[b * 2 + 1]!) / 2);
    const weights = new Map<number, number>();
    for (const end of [a, b]) {
      for (let c = 0; c < 4; c++) {
        const joint = skinIndex[end * 4 + c]!;
        weights.set(joint, (weights.get(joint) ?? 0) + skinWeight[end * 4 + c]! / 2);
      }
    }
    const top = [...weights].sort((x, y) => y[1] - x[1]).slice(0, 4);
    while (top.length < 4) top.push([0, 0]);
    const total = top.reduce((sum, [, w]) => sum + w, 0) || 1;
    skinIndex.push(...top.map(([joint]) => joint));
    skinWeight.push(...top.map(([, w]) => w / total));
    middles.set(key, id);
    return id;
  };

  const index: number[] = [];
  const faces = source.getIndex()!;
  for (let i = 0; i < faces.count; i += 3) {
    const [a, b, c] = [faces.getX(i), faces.getX(i + 1), faces.getX(i + 2)];
    const [ab, bc, ca] = [middle(a, b), middle(b, c), middle(c, a)];
    index.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(normal, 3));
  out.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  out.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
  out.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
  out.setIndex(index);
  return out;
}

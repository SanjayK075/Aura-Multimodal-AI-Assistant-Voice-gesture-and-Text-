/** Satellites: NASA's own model of the real Aura spacecraft, launched in 2004 to study the air. */
import * as THREE from "three";

import { damp, keyLight, rimLight, starField, type Loaders, type SceneHandle } from "./engine";

export default async function orbit(load: Loaders): Promise<SceneHandle> {
  const [model, env, crumple] = await Promise.all([load.model("aura.glb"), load.env("night"), load.texture("crumple.webp", { repeat: 3 })]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 400);
  camera.position.z = 11.4;
  scene.background = new THREE.Color("#010204");
  scene.environment = env;
  scene.environmentIntensity = 0.3;

  const craft = model.scene;
  craft.position.sub(new THREE.Box3().setFromObject(craft).getCenter(new THREE.Vector3()));
  const spin = new THREE.Group().add(craft);
  const pose = new THREE.Group().add(spin);
  pose.scale.setScalar(0.27);
  pose.rotation.set(0.35, -0.6, -0.9);
  scene.add(pose);

  // The file's own materials are flat colours. These behave like foil, glass and painted metal.
  const foil = (color: string, dents: number) =>
    new THREE.MeshPhysicalMaterial({ color, metalness: 1, roughness: 0.25, normalMap: crumple, normalScale: new THREE.Vector2(dents, dents) });
  const materials: Record<string, THREE.Material> = {
    foil_gold: foil("#d99a3a", 1.5),
    foil_silver: foil("#c9ccd0", 1.2),
    black_krinkle: new THREE.MeshPhysicalMaterial({ color: "#0a0a0b", metalness: 0.4, roughness: 0.45, normalMap: crumple }),
    shiny_panel: new THREE.MeshPhysicalMaterial({ color: "#b9bdc4", metalness: 0.9, roughness: 0.3 }),
  };
  craft.traverse((part) => {
    if (!(part instanceof THREE.Mesh)) return;
    part.castShadow = part.receiveShadow = true;
    const { name, map } = part.material as THREE.MeshStandardMaterial;
    part.material =
      materials[name] ??
      new THREE.MeshPhysicalMaterial({
        map,
        color: map ? "#ffffff" : "#8d9096",
        metalness: 0.35,
        roughness: 0.42,
        clearcoat: 0.4,
        clearcoatRoughness: 0.2,
        side: THREE.DoubleSide,
      });
  });

  keyLight(scene, "#fff6ea", 6.5, [-5, 4, 6], 3.4);
  rimLight(scene, "#4f8fd8", 2.4, [2, -6, 1.5]); // light bouncing up off the Earth
  rimLight(scene, "#ffd9b0", 2.2, [5, 2, -5]);

  // Stars, crowded along the tilted band of the Milky Way.
  const tilt = new THREE.Euler(0, 0, 0.7);
  const stars = starField(
    7000,
    12,
    (r, i) => (i > 2500 ? r() ** 9 * 1.1 + 0.045 : r() ** 6 * 2.6 + 0.05),
    (v, r, i) => {
      if (i > 2500) v.y = (r() + r() + r() - 1.5) * 0.36;
      v.applyEuler(tilt);
    },
  );
  scene.add(stars);

  return {
    scene,
    camera,
    look: { glow: 0.12, cut: 1.3, vignette: 0.3, grain: 0.022 },
    tick(t, dt, p) {
      spin.rotation.y = t * 0.09;
      pose.rotation.y = damp(pose.rotation.y, -0.6 + p.x * 0.8, 2, dt);
      pose.rotation.x = damp(pose.rotation.x, 0.35 - p.y * 0.5, 2, dt);
      pose.position.y = Math.sin(t * 0.3) * 0.06;
      stars.rotation.y = t * 0.004 + p.x * 0.03;
    },
  };
}

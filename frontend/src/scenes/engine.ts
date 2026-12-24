/**
 * Draws a scene the way a camera would record it: light taken from photographs of
 * real places, depth of field, bloom, a film-like response to brightness, and a
 * little grain. Every scene in this folder is drawn by this one renderer.
 */
import * as THREE from "three";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";

export interface Look {
  /** Distance that is in focus, and how quickly things blur away from it. Leave out for everything sharp. */
  focus?: number;
  aperture?: number;
  /** Bloom: how much, and how bright something must be to glow. */
  glow?: number;
  cut?: number;
  exposure?: number;
  vignette?: number;
  grain?: number;
  /** Draw at a fraction of the screen's resolution (for heavy full-screen shaders). */
  resolution?: number;
}

export interface Pointer {
  x: number;
  y: number;
}

export interface SceneHandle {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  look: Look;
  /** Move everything on. `t` is seconds since the scene opened, `pointer` runs from -1 to 1. */
  tick(t: number, dt: number, pointer: Pointer): void;
  /** Told the drawing size, and how far the subject is moved sideways, as a fraction of the width. */
  resize?(width: number, height: number, shiftX: number): void;
}

export interface Loaders {
  /** Light from a photograph of a real place. */
  env(name: string): Promise<THREE.Texture>;
  texture(path: string, options?: { color?: boolean; repeat?: number }): Promise<THREE.Texture>;
  model(path: string): Promise<GLTF>;
}

export type SceneFactory = (load: Loaders) => Promise<SceneHandle>;

// ---- helpers shared by the scenes ------------------------------------------------

/** Ease a value towards a target at the same speed whatever the frame rate. */
export const damp = (from: number, to: number, speed: number, dt: number) => from + (to - from) * (1 - Math.exp(-speed * dt));

export function smooth(a: number, b: number, x: number): number {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
}

/** Repeatable random numbers, so a scene looks the same on every visit. */
export function random(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** A softly lit studio wall. */
export function backdrop(inner: string, outer: string, cx = 0.6, cy = 0.45): THREE.Texture {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 288;
  const g = canvas.getContext("2d")!;
  const gradient = g.createRadialGradient(cx * 512, cy * 288, 0, cx * 512, cy * 288, 380);
  gradient.addColorStop(0, inner);
  gradient.addColorStop(1, outer);
  g.fillStyle = gradient;
  g.fillRect(0, 0, 512, 288);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The main lamp, with soft shadows. */
export function keyLight(scene: THREE.Scene, color: string, power: number, position: [number, number, number], reach = 4): THREE.DirectionalLight {
  const light = new THREE.DirectionalLight(color, power);
  light.position.set(...position);
  light.castShadow = true;
  light.shadow.mapSize.set(2048, 2048);
  light.shadow.radius = 5;
  light.shadow.bias = -0.0004;
  light.shadow.normalBias = 0.02;
  Object.assign(light.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 0.1, far: 40 });
  scene.add(light, light.target);
  return light;
}

export function rimLight(scene: THREE.Scene, color: string, power: number, position: [number, number, number]): void {
  const light = new THREE.DirectionalLight(color, power);
  light.position.set(...position);
  scene.add(light);
}

/** A mesh that casts and catches shadows. */
export function solid(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = mesh.receiveShadow = true;
  return mesh;
}

export function starField(
  count: number,
  seed: number,
  brightness: (r: () => number, i: number) => number,
  place?: (v: THREE.Vector3, r: () => number, i: number) => void,
): THREE.Points {
  const r = random(seed);
  const positions: number[] = [];
  const colors: number[] = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    v.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
    place?.(v, r, i);
    v.normalize().multiplyScalar(120);
    positions.push(v.x, v.y, v.z);
    const b = brightness(r, i);
    const warmth = r();
    colors.push(b * (0.82 + warmth * 0.35), b * 0.92, b * (1.18 - warmth * 0.32));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.Points(geometry, new THREE.PointsMaterial({ size: 1.5, sizeAttenuation: false, vertexColors: true }));
}

// ---- drawing over the whole screen --------------------------------------------------

type Uniforms = Record<string, THREE.IUniform>;

const uniforms = (values: Record<string, unknown>): Uniforms => Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { value }]));

/** One triangle that covers the screen. */
function screenTriangle(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2));
  return geometry;
}

/** A shader run once for every pixel. `v` is the position on screen, 0 to 1. */
export function screenPass(fragment: string, values: Uniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: "varying vec2 v; void main() { v = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `varying vec2 v;\n${fragment}`,
    uniforms: values,
    depthTest: false,
    depthWrite: false,
  });
}

export function screenMesh(material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(screenTriangle(), material);
  mesh.frustumCulled = false;
  return mesh;
}

// Blur each pixel by how far it is from the focus distance, without letting sharp things bleed outwards.
const DEPTH_OF_FIELD = `
  uniform sampler2D t, d;
  uniform vec2 px;
  uniform float near, far, focus, scale, maxR;
  float z(vec2 u) { float q = texture2D(d, u).r; return near * far / (far - q * (far - near)); }
  float blur(float a) { return clamp(abs(1.0 / focus - 1.0 / a) * scale, 0.0, 1.0) * maxR; }
  void main() {
    float cz = z(v), cs = blur(cz);
    vec3 c = min(texture2D(t, v).rgb, vec3(30.0));
    float n = 1.0, r = 1.3;
    for (int i = 0; i < 64; i++) {
      if (r > maxR) break;
      float a = float(i) * 2.39996;
      vec2 q = v + vec2(cos(a), sin(a)) * px * r;
      vec3 s = min(texture2D(t, q).rgb, vec3(30.0));
      float sz = z(q), ss = blur(sz);
      if (sz > cz) ss = min(ss, cs * 2.0);
      c += mix(c / n, s, smoothstep(r - 0.6, r + 0.6, ss));
      n += 1.0;
      r += 1.885 / r;
    }
    gl_FragColor = vec4(c / n, 1.0);
  }`;

const BRIGHT = `
  uniform sampler2D t;
  uniform vec2 px;
  uniform float cut;
  void main() {
    vec3 c = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec2 o = vec2(i < 2 ? -1.0 : 1.0, mod(float(i), 2.0) * 2.0 - 1.0) * px;
      vec3 s = min(texture2D(t, v + o).rgb, vec3(40.0));
      float l = max(s.r, max(s.g, s.b));
      c += s * max(l - cut, 0.0) / max(l, 1e-4);
    }
    gl_FragColor = vec4(c * 0.25, 1.0);
  }`;

const SHRINK = `
  uniform sampler2D t;
  uniform vec2 px;
  void main() {
    vec3 c = texture2D(t, v).rgb * 4.0;
    for (int i = 0; i < 4; i++) c += texture2D(t, v + vec2(i < 2 ? -1.0 : 1.0, mod(float(i), 2.0) * 2.0 - 1.0) * px).rgb;
    gl_FragColor = vec4(c / 8.0, 1.0);
  }`;

const GROW = `
  uniform sampler2D t, b;
  uniform vec2 px;
  void main() {
    vec3 c = vec3(0.0);
    for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++)
      c += texture2D(t, v + vec2(x, y) * px).rgb * (x == 0 ? 2.0 : 1.0) * (y == 0 ? 2.0 : 1.0);
    gl_FragColor = vec4(texture2D(b, v).rgb + c / 16.0 * 0.9, 1.0);
  }`;

// The ACES curve (Stephen Hill's fit): bright things roll off gently, as they do on film.
const FILM = `
  uniform sampler2D t, b;
  uniform float glow, exposure, time, grain, vignette, aspect;
  vec3 aces(vec3 c) {
    mat3 A = mat3(0.59719, 0.076, 0.0284, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
    mat3 B = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
    c = A * (c / 0.6);
    c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.432951) + 0.238081);
    return clamp(B * c, 0.0, 1.0);
  }
  float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  void main() {
    vec3 c = texture2D(t, v).rgb + texture2D(b, v).rgb * glow;
    c *= exposure * (1.0 - vignette * smoothstep(0.35, 1.15, length((v - 0.5) * vec2(aspect, 1.0))));
    c = aces(c);
    c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
    gl_FragColor = vec4(c + (hash(gl_FragCoord.xy + fract(time) * 61.0) - 0.5) * grain, 1.0);
  }`;

const LEVELS = 6;
const SCENE_FILES = `${import.meta.env.BASE_URL}scenes/`;
const TEXTURE_FILES = `${import.meta.env.BASE_URL}textures/`;

export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly load: Loaders;
  /** Most pixels drawn per screen pixel. Lowered on computers that can't keep up. */
  sharpness = 1.5;

  private readonly flat = new THREE.Scene();
  private readonly flatCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly triangle: THREE.Mesh;
  private readonly main: THREE.WebGLRenderTarget;
  private readonly soft: THREE.WebGLRenderTarget;
  private readonly down: THREE.WebGLRenderTarget[];
  private readonly up: THREE.WebGLRenderTarget[];
  private readonly dof: THREE.ShaderMaterial;
  private readonly bright = screenPass(BRIGHT, uniforms({ t: null, px: new THREE.Vector2(), cut: 1 }));
  private readonly shrink = screenPass(SHRINK, uniforms({ t: null, px: new THREE.Vector2() }));
  private readonly grow = screenPass(GROW, uniforms({ t: null, b: null, px: new THREE.Vector2() }));
  private readonly film = screenPass(FILM, uniforms({ t: null, b: null, glow: 0, exposure: 1, time: 0, grain: 0, vignette: 0, aspect: 1 }));

  constructor() {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.triangle = screenMesh(this.film);
    this.flat.add(this.triangle);

    const target = (options: THREE.RenderTargetOptions = {}) =>
      new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, ...options });
    this.main = target({ depthBuffer: true, samples: 4 });
    this.main.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
    this.soft = target();
    this.down = Array.from({ length: LEVELS }, () => target());
    this.up = Array.from({ length: LEVELS - 1 }, () => target());
    this.dof = screenPass(
      DEPTH_OF_FIELD,
      uniforms({ t: null, d: this.main.depthTexture, px: new THREE.Vector2(), near: 0.1, far: 100, focus: 5, scale: 1, maxR: 12 }),
    );
    this.load = this.loaders();
  }

  /** Files are fetched once and shared by every scene that uses them. */
  private loaders(): Loaders {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const cache = new Map<string, Promise<THREE.Texture>>();
    const once = (key: string, make: () => Promise<THREE.Texture>) => {
      const found = cache.get(key);
      if (found) return found;
      const made = make();
      cache.set(key, made);
      made.catch(() => cache.delete(key)); // try again next time
      return made;
    };
    return {
      env: (name) =>
        once(`env ${name}`, async () => {
          const photo = await new EXRLoader().loadAsync(`${SCENE_FILES}${name}.exr`);
          photo.mapping = THREE.EquirectangularReflectionMapping;
          const light = pmrem.fromEquirectangular(photo).texture;
          photo.dispose();
          return light;
        }),
      texture: (path, { color = false, repeat = 1 } = {}) =>
        once(`${path} ${repeat}`, async () => {
          const texture = await new THREE.TextureLoader().loadAsync((path.startsWith("earth-") ? TEXTURE_FILES : SCENE_FILES) + path);
          if (color) texture.colorSpace = THREE.SRGBColorSpace;
          texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
          texture.repeat.set(repeat, repeat);
          texture.anisotropy = 8;
          return texture;
        }),
      model: (path) => new GLTFLoader().loadAsync(SCENE_FILES + path),
    };
  }

  /** Get a scene's shaders ready before it is first shown, so the page doesn't freeze. */
  async prepare({ scene, camera }: SceneHandle): Promise<void> {
    this.renderer.setRenderTarget(this.main);
    const ready = this.renderer.compileAsync(scene, camera);
    this.renderer.setRenderTarget(null);
    await ready;
  }

  /** `shift` moves the subject away from the middle, as fractions of the window. */
  resize(handle: SceneHandle, width: number, height: number, shift: { x: number; y: number }): void {
    const ratio = Math.min(window.devicePixelRatio || 1, this.sharpness);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    const scale = ratio * (handle.look.resolution ?? 1);
    const w = Math.max(8, Math.round(width * scale));
    const h = Math.max(8, Math.round(height * scale));
    this.main.setSize(w, h);
    this.soft.setSize(w, h);
    [...this.down, ...this.up].forEach((target, i) => {
      const level = i < LEVELS ? i + 1 : i - LEVELS + 1;
      target.setSize(Math.max(1, w >> level), Math.max(1, h >> level));
    });
    this.film.uniforms.aspect!.value = width / height;
    const { camera } = handle;
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.userData.fov ??= camera.fov;
      const base = camera.userData.fov as number;
      camera.aspect = width / height;
      // Tall windows widen the view, so the subject still fits across.
      const tall = Math.tan((base * Math.PI) / 360) * (1.45 / camera.aspect);
      camera.fov = camera.aspect > 1.45 ? base : (Math.atan(tall) * 360) / Math.PI;
      camera.setViewOffset(width, height, -shift.x * width, shift.y * height, width, height);
    }
    handle.resize?.(w, h, shift.x);
  }

  render({ scene, camera, look }: SceneHandle, time: number): void {
    const { width: w, height: h } = this.main;
    this.renderer.setRenderTarget(this.main);
    this.renderer.render(scene, camera);

    let picture = this.main.texture;
    if (look.aperture && look.focus) {
      const u = this.dof.uniforms;
      u.t!.value = picture;
      u.px!.value.set(1 / w, 1 / h);
      u.near!.value = camera.near;
      u.far!.value = camera.far;
      u.focus!.value = look.focus;
      u.scale!.value = look.aperture;
      u.maxR!.value = Math.max(5, h * 0.012);
      this.pass(this.dof, this.soft);
      picture = this.soft.texture;
    }

    this.bright.uniforms.t!.value = picture;
    this.bright.uniforms.px!.value.set(1 / w, 1 / h);
    this.bright.uniforms.cut!.value = look.cut ?? 1;
    this.pass(this.bright, this.down[0]!);
    for (let i = 1; i < LEVELS; i++) {
      const from = this.down[i - 1]!;
      this.shrink.uniforms.t!.value = from.texture;
      this.shrink.uniforms.px!.value.set(1 / from.width, 1 / from.height);
      this.pass(this.shrink, this.down[i]!);
    }
    let last = this.down[LEVELS - 1]!;
    for (let i = LEVELS - 2; i >= 0; i--) {
      this.grow.uniforms.t!.value = last.texture;
      this.grow.uniforms.b!.value = this.down[i]!.texture;
      this.grow.uniforms.px!.value.set(1 / last.width, 1 / last.height);
      this.pass(this.grow, this.up[i]!);
      last = this.up[i]!;
    }

    const u = this.film.uniforms;
    u.t!.value = picture;
    u.b!.value = last.texture;
    u.glow!.value = look.glow ?? 0.12;
    u.exposure!.value = look.exposure ?? 1;
    u.time!.value = time;
    u.grain!.value = look.grain ?? 0.028;
    u.vignette!.value = look.vignette ?? 0.4;
    this.pass(this.film, null);
  }

  private pass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.triangle.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.flat, this.flatCamera);
  }

  /** Free everything a scene made for itself. Files it loaded stay cached. */
  release({ scene }: SceneHandle): void {
    scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      mesh.geometry?.dispose();
      if (object instanceof THREE.Light || object instanceof THREE.InstancedMesh) object.dispose();
      for (const material of [mesh.material ?? []].flat()) {
        const { map, normalMap } = material as THREE.MeshStandardMaterial;
        for (const texture of [map, normalMap]) if (texture instanceof THREE.CanvasTexture) texture.dispose();
        material.dispose();
      }
    });
    if (scene.background instanceof THREE.Texture) scene.background.dispose();
    this.renderer.renderLists.dispose();
  }

  dispose(): void {
    [this.main, this.soft, ...this.down, ...this.up].forEach((target) => target.dispose());
    this.renderer.dispose();
  }
}

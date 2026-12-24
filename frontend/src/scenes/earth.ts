/**
 * Earth Watch, the one page with a globe: NASA's photograph of the surface, a cloud
 * layer that casts shadows, city lights after dark, and air glowing at the edge.
 * It also has a hologram look, drawn in lines. globeControl says which way it faces.
 */
import * as THREE from "three";
import type { Topology } from "topojson-specification";
import landTopology from "world-atlas/land-110m.json";

import { angleDelta, graticuleSegments, landSegments, latLonToVec3 } from "../lib/geo";
import { globeControl } from "../lib/globeControl";
import { subsolarPoint } from "../lib/sun";
import { useEarthLayers } from "../store/earthLayers";
import { globePointsOf, useStore } from "../store/useStore";
import type { GeoPoint } from "../store/types";
import { damp, starField, type Loaders, type SceneHandle } from "./engine";

const RADIUS = 1.5;

const SURFACE_VERTEX = `
  varying vec2 q;
  varying vec3 n, w, tt;
  void main() {
    q = uv;
    n = normalize(mat3(modelMatrix) * normal);
    tt = normalize(mat3(modelMatrix) * cross(vec3(0.0, 1.0, 0.0), normal) + 1e-5);
    vec4 p = modelMatrix * vec4(position, 1.0);
    w = p.xyz;
    gl_Position = projectionMatrix * viewMatrix * p;
  }`;

const SURFACE = `
  uniform sampler2D day, lit, sea, cl, nm;
  uniform vec3 sun, eye;
  uniform float drift, cover, even, lights;
  varying vec2 q;
  varying vec3 n, w, tt;
  float h(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0-2.0*f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y);
  }
  float cloud(vec2 u) {
    float c = texture2D(cl, u).r;
    float d = vn(u * vec2(900.0, 450.0)) * 0.5 + vn(u * vec2(2100.0, 1050.0)) * 0.3 + vn(u * vec2(4300.0, 2150.0)) * 0.2;
    return smoothstep(0.12, 0.95, c + (d-0.5) * 0.55 * smoothstep(0.03, 0.4, c));
  }
  void main() {
    vec3 N = normalize(n), T = normalize(tt), B = cross(N, T), V = normalize(eye - w);
    vec3 m = texture2D(nm, q).xyz * 2.0-1.0;
    vec3 P = normalize(N + (T * m.x + B * m.y) * 0.8);
    vec2 cq = q + vec2(drift, 0.0);
    float c = cloud(cq) * cover;
    float l = mix(dot(N, sun), 1.0, even), lp = mix(max(dot(P, sun), 0.0), 0.62 + 0.38 * dot(P, V), even);
    l = mix(l, -0.5, lights);
    lp *= 1.0-lights;
    float shade = 1.0-0.6 * cover * cloud(cq + vec2(dot(sun, T), dot(sun, B))*-0.0035);
    float dayK = smoothstep(-0.06, 0.22, l);
    vec3 col = texture2D(day, q).rgb;
    float o = texture2D(sea, q).r;
    col = mix(col, col * col * 1.5 + vec3(0.0, 0.004, 0.012), o * 0.5);
    vec3 warm = mix(vec3(1.0, 0.42, 0.18), vec3(1.0), smoothstep(0.0, 0.32, l));
    vec3 r = col * lp * warm * shade * 2.7;
    float sp = pow(max(dot(reflect(-sun, normalize(mix(N, P, 0.15))), V), 0.0), 46.0);
    r += o * sp * warm * 0.75 * (1.0-c);
    r = mix(r, warm * (pow(max(l + 0.05, 0.0), 0.85)) * 2.5, c * 0.94);
    vec3 li = texture2D(lit, q).rgb;
    // The picture tints bare land blue. Only the red channel is lamps.
    r += li.r * smoothstep(0.004, 0.05, li.r) * vec3(1.0, 0.7, 0.38) * 20.0 * (1.0 - dayK) * (1.0 - c * 0.7);
    r += texture2D(day, q).rgb * vec3(0.6, 0.8, 1.2) * 0.07 * (1.0 - dayK); // moonlight, so land still shows
    float f = pow(1.0-max(dot(N, V), 0.0), 2.6);
    r = mix(r, vec3(0.22, 0.48, 1.0) * warm * 1.5 * max(smoothstep(-0.18, 0.35, l), lights * 0.12), f * 0.78);
    gl_FragColor = vec4(r, 1.0);
  }`;

const AIR_VERTEX = `
  varying vec3 w;
  void main() {
    vec4 p = modelMatrix * vec4(position, 1.0);
    w = p.xyz;
    gl_Position = projectionMatrix * viewMatrix * p;
  }`;

const AIR = `
  #define R ${RADIUS.toFixed(2)}
  uniform vec3 sun, eye;
  uniform float even, lights;
  varying vec3 w;
  void main() {
    vec3 d = normalize(w - eye);
    float b = dot(-eye, d);
    vec3 c = eye + d * b;
    float h = (length(c) - R) / (R * 0.045);
    float a = exp(-max(h, 0.0) * 5.2) * smoothstep(1.0, 0.75, h);
    float l = mix(mix(dot(normalize(c), sun), 1.0, even), 0.12, lights);
    vec3 col = mix(vec3(1.0, 0.38, 0.12), vec3(0.25, 0.55, 1.0), smoothstep(-0.12, 0.22, l));
    gl_FragColor = vec4(col * a * smoothstep(-0.28, 0.3, l) * (2.1 - lights * 1.5), 1.0);
  }`;

// A bright band that sweeps up the planet, over a faint fill so it reads as solid.
const SCAN = `
  uniform float scan;
  varying vec3 p, n;
  void main() {
    float facing = abs(normalize(n).z);
    float band = exp(-pow((p.y - scan) * 6.0, 2.0));
    float a = 0.05 + 0.16 * (1.0 - facing) + band * 0.16 + (0.5 + 0.5 * sin(p.y * 110.0)) * 0.03;
    gl_FragColor = vec4(vec3(0.3, 0.66, 1.0) * (0.6 + band * 0.9), a);
  }`;

function lines(positions: Float32Array, color: THREE.ColorRepresentation, opacity: number): THREE.LineSegments {
  const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(positions, 3));
  return new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
}

function hologram(): { group: THREE.Group; scan: { value: number } } {
  const scan = { value: 0 };
  const core = new THREE.Mesh(new THREE.SphereGeometry(RADIUS * 0.997, 96, 64), new THREE.MeshBasicMaterial({ color: "#02070d" }));
  const glow = new THREE.Mesh(
    new THREE.SphereGeometry(RADIUS, 96, 64),
    new THREE.ShaderMaterial({
      uniforms: { scan },
      vertexShader:
        "varying vec3 p, n; void main() { p = position; n = normalMatrix * normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: SCAN,
      transparent: true,
      depthWrite: false,
    }),
  );
  const land = lines(landSegments(landTopology as unknown as Topology, RADIUS * 1.002), new THREE.Color("#7cc4ff").multiplyScalar(1.6), 0.95);
  const grid = lines(graticuleSegments(30, RADIUS * 1.001), "#4f9ad8", 0.16);
  return { group: new THREE.Group().add(core, glow, grid, land), scan };
}

function orbitRings(): THREE.Group {
  const rings = new THREE.Group();
  for (const [size, x, y, opacity] of [
    [1.32, 1.25, 0.3, 0.3],
    [1.46, 1.1, -0.5, 0.2],
    [1.2, 0.35, 0.9, 0.24],
  ] as const) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(RADIUS * size, RADIUS * size + 0.005, 200),
      new THREE.MeshBasicMaterial({ color: "#bfe0ff", transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }),
    );
    ring.rotation.set(x, y, 0);
    rings.add(ring);
  }
  return rings;
}

const OUT = new THREE.Vector3(0, 0, 1);

/** A glowing dot with a ring that keeps spreading from it. */
function marker(point: GeoPoint): THREE.Group {
  const material = (opacity: number) =>
    new THREE.MeshBasicMaterial({
      color: new THREE.Color("#ff6b2c").multiplyScalar(1.8),
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
  const group = new THREE.Group().add(
    new THREE.Mesh(new THREE.CircleGeometry(0.02, 24), material(1)),
    new THREE.Mesh(new THREE.RingGeometry(0.03, 0.036, 40), material(0.9)),
  );
  group.position.set(...latLonToVec3(point.lat, point.lon, RADIUS * 1.004));
  group.quaternion.setFromUnitVectors(OUT, group.position.clone().normalize());
  return group;
}

export default async function earth(load: Loaders): Promise<SceneHandle> {
  const [day, lit, sea, cl, nm] = await Promise.all([
    load.texture("earth-day.webp", { color: true }),
    load.texture("earth-lights.webp", { color: true }),
    load.texture("earth-sea.webp"),
    load.texture("earth-clouds.webp"),
    load.texture("earth-normal.webp"),
  ]);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 200);
  scene.background = new THREE.Color("#000103");

  const sun = new THREE.Vector3(1, 0, 0);
  const u = {
    day: { value: day },
    lit: { value: lit },
    sea: { value: sea },
    cl: { value: cl },
    nm: { value: nm },
    sun: { value: sun },
    eye: { value: camera.position },
    drift: { value: 0 },
    cover: { value: 1 },
    even: { value: 0 },
    lights: { value: 0 },
  };
  const surface = new THREE.Mesh(
    new THREE.SphereGeometry(RADIUS, 160, 120),
    new THREE.ShaderMaterial({ uniforms: u, vertexShader: SURFACE_VERTEX, fragmentShader: SURFACE }),
  );
  const air = new THREE.Mesh(
    new THREE.SphereGeometry(RADIUS * 1.045, 160, 120),
    new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: AIR_VERTEX,
      fragmentShader: AIR,
      transparent: true,
      depthWrite: false,
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
    }),
  );
  const holo = hologram();
  const rings = orbitRings();
  const markers = new THREE.Group();
  const globe = new THREE.Group().add(surface, holo.group, rings, markers);
  const stars = starField(2600, 4, (r) => r() ** 7 * 2.2 + 0.05);
  scene.add(globe, air, stars);

  let shown: unknown = null;
  let points: GeoPoint[] = [];
  let size = { width: 1, height: 1 };
  const at = new THREE.Vector3();

  return {
    scene,
    camera,
    look: { glow: 0.13, cut: 0.9, vignette: 0.25, grain: 0.02 },
    resize() {
      size = { width: window.innerWidth, height: window.innerHeight };
    },
    tick(t, dt, p) {
      const control = globeControl;
      const { settings, panels } = useStore.getState();
      const { terminator, clouds, rings: showRings } = useEarthLayers.getState();

      if (control.target) {
        const ease = Math.min(1, dt * 3.2);
        const yaw = angleDelta(control.yaw, control.target.yaw);
        const pitch = control.target.pitch - control.pitch;
        control.yaw += yaw * ease;
        control.pitch += pitch * ease;
        if (Math.abs(yaw) < 0.002 && Math.abs(pitch) < 0.002) control.target = null;
      } else if (performance.now() - control.lastInput > 6000) {
        control.yaw += dt * control.drift;
      }
      globe.rotation.set(control.pitch, control.yaw, 0);
      const distance = 8.6 / control.zoom;
      control.moving = control.target !== null || performance.now() - control.lastInput < 1500 || Math.abs(camera.position.z - distance) > 0.01;
      camera.position.z = camera.position.z ? damp(camera.position.z, distance, 8, dt) : distance;

      const { lat, lon } = subsolarPoint(new Date());
      sun.set(...latLonToVec3(lat, lon, 1)).applyEuler(globe.rotation);

      const style = settings.earthStyle;
      surface.visible = style !== "hologram";
      holo.group.visible = !surface.visible;
      holo.scan.value = Math.sin(t * 0.55) * RADIUS;
      u.cover.value = damp(u.cover.value, clouds && style === "satellite" ? 1 : 0, 3, dt);
      u.lights.value = damp(u.lights.value, style === "satellite" ? 0 : 1, 3, dt);
      u.even.value = damp(u.even.value, terminator || style !== "satellite" ? 0 : 1, 3, dt);
      u.drift.value = -t * 0.00035;
      rings.visible = showRings;
      rings.children.forEach((ring, i) => (ring.rotation.z += dt * (0.1 + i * 0.06) * (i % 2 ? -1 : 1)));
      stars.rotation.y = t * 0.002 + p.x * 0.02;

      if (shown !== panels) {
        shown = panels;
        points = globePointsOf(panels);
        for (const old of markers.children)
          for (const part of (old as THREE.Group).children) {
            (part as THREE.Mesh).geometry.dispose();
            ((part as THREE.Mesh).material as THREE.Material).dispose();
          }
        markers.clear();
        if (points.length) markers.add(...points.map(marker));
      }
      const phase = (t * 0.7) % 1;
      for (const group of markers.children) {
        const ring = group.children[1] as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
        ring.scale.setScalar(1 + phase * 2.2);
        ring.material.opacity = 0.9 * (1 - phase);
      }

      // Where each marker's label belongs on screen, and whether it is on the near side.
      globe.updateMatrixWorld(true);
      camera.updateMatrixWorld();
      control.labels = points.map((point) => {
        globe.localToWorld(at.set(...latLonToVec3(point.lat, point.lon, RADIUS * 1.03)));
        const visible = at.clone().normalize().dot(camera.position.clone().sub(at).normalize()) > 0.12;
        at.project(camera);
        return { x: (at.x / 2 + 0.5) * size.width, y: (0.5 - at.y / 2) * size.height, visible };
      });
    },
  };
}

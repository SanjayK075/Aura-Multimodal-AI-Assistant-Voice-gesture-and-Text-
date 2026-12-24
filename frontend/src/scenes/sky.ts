/** Weather & Air: ray-marched clouds over open water, under the sky the forecast describes. */
import * as THREE from "three";

import type { SkyLook } from "../lib/skyNow";
import { damp, random, screenMesh, screenPass, type Loaders, type SceneHandle } from "./engine";
import { feed } from "./feed";

const CLOUDS = `
  precision highp float;
  precision highp sampler3D;
  uniform sampler3D n3;
  uniform sampler2D wn;
  uniform float t, asp, yaw, pitch, cover, thick, rain, snow, flash, night, shift;
  uniform vec3 sun, hi, lo, light, amb;
  float hs(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float den(vec3 p, bool fine) {
    float h = (p.y - 1.5) / 2.6;
    if(h < 0.0 || h > 1.0)return 0.0;
    vec3 q = p + vec3(t * 0.09, 0.0, t * 0.03);
    float big = texture(n3, q * vec3(0.055, 0.03, 0.055)).r, b = texture(n3, q * 0.16).r;
    float s = big * 0.62 + b * 0.5 - (1.0-cover) - h * h * 0.34;
    s *= smoothstep(0.0, 0.09, h);
    if(s <= 0.0)return 0.0;
    s -= (1.0-texture(n3, q * 0.47).r) * 0.16;
    if(fine)s -= (1.0-texture(n3, q * 1.35 + vec3(0.0, t * 0.02, 0.0)).r) * 0.07;
    return clamp(s * 3.6, 0.0, 1.0) * thick;
  }
  vec3 dome(vec3 d) {
    float h = max(d.y, 0.0);
    vec3 c = mix(lo, hi, 1.0-exp(-h * 4.2));
    float m = max(dot(d, sun), 0.0);
    c += light * (pow(m, 6.0) * 0.10 + pow(m, 60.0) * 0.28) * (1.0-rain * 0.9);
    c += light * smoothstep(0.99955, 0.9998, m) * mix(14.0, 5.0, night) * (1.0-rain);
    if(night > 0.01) {
      vec2 g = vec2(atan(d.x, -d.z), asin(d.y)) * 90.0;
      vec2 c0 = floor(g);
      float s = hs(c0);
      vec2 o = fract(g) - 0.5 - (vec2(hs(c0 + 7.0), hs(c0 + 3.0)) - 0.5) * 0.7;
      c += vec3(0.85, 0.92, 1.0) * step(0.93, s) * smoothstep(0.16, 0.0, length(o)) * night * (s-0.92) * 16.0*smoothstep(0.02, 0.25, d.y) * (1.0-rain);
    }
    return c;
  }
  vec4 clouds(vec3 o, vec3 d, float dither) {
    if(d.y < 0.012)return vec4(0.0, 0.0, 0.0, 1.0);
    float a = (1.5 - o.y) / d.y, b = min((4.1 - o.y) / d.y, 46.0);
    if(a > 46.0)return vec4(0.0, 0.0, 0.0, 1.0);
    float st = (b - a) / 44.0, s = a + st * dither, T = 1.0;
    vec3 L = vec3(0.0);
    float m = dot(d, sun), ph = mix(1.1, 0.55, smoothstep(-1.0, 1.0, m)) * 0.5 + 1.5 * pow(max(m, 0.0), 7.0) + 0.25;
    for(int i = 0;i < 44;i++) {
      vec3 p = o + d * s;
      float q = den(p, true);
      if(q > 0.01) {
        float od = 0.0;
        for(int j = 1;j < 5;j++)od += den(p + sun * float(j) * float(j) * 0.1, false) * float(j) * 0.2;
        float beer = exp(-od * 2.2) * 0.8 + exp(-od * 0.5) * 0.2;
        float pw = 1.0-exp(-q * 5.0);
        float h = clamp((p.y - 1.5) / 2.6, 0.0, 1.0);
        vec3 c = light * beer * ph * mix(1.0, pw, 0.55) * 1.5 + amb * (0.42 + 0.75 * h);
        c += vec3(0.75, 0.82, 1.0) * flash * exp(-length(p.xz - vec2(3.5, -11.0)) * 0.32) * (1.1 - h);
        float e = exp(-q * st * 4.2);
        vec3 far = dome(normalize(vec3(d.x, 0.04, d.z)));
        c = mix(far, c, exp(-s * 0.052));
        L += T * (1.0-e) * c;
        T *= e;
        if(T < 0.02)break;
      }
      s += st;
    }
    return vec4(L, T);
  }
  void main() {
    vec2 p = (v-0.5) * vec2(asp, 1.0);
    p.x -= shift;
    vec3 d = normalize(vec3(p.x, p.y + 0.13, -1.02));
    float c = cos(yaw), s = sin(yaw), cp = cos(pitch), sp = sin(pitch);
    d.yz = mat2(cp, -sp, sp, cp) * d.yz;
    d.xz = mat2(c, s, -s, c) * d.xz;
    vec3 o = vec3(0.0, 0.38, 0.0);
    float di = fract(52.9829 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))) + t * 7.0);
    vec3 col;
    float fr = 1.0;
    vec3 rd = d;
    bool sea = d.y < -0.003;
    float dist = 0.0;
    if(sea) {
      dist = -o.y / d.y;
      vec2 w = o.xz + d.xz * dist;
      vec3 n = vec3(0.0);
      n.xz += (texture2D(wn, w * 0.32 + t * 0.013).xy-0.5);
      n.xz += (texture2D(wn, w * 0.11 - t * 0.009).yx-0.5) * 1.2;
      n.xz += (texture2D(wn, w * 0.9 + t * vec2(0.02, -0.03)).xy-0.5) * 0.6 * exp(-dist * 0.12);
      n = normalize(vec3(n.x, mix(3.4, 2.2, rain) + dist * 0.22, n.z));
      fr = 0.02 + 0.98 * pow(1.0-max(dot(-d, n), 0.0), 5.0);
      rd = reflect(d, n);
      rd.y = abs(rd.y) + 0.015;
      rd = normalize(rd);
    }
    vec4 k = clouds(o, rd, di);
    col = dome(rd) * k.a + k.rgb;
    if(sea) {
      vec3 deep = mix(hi, lo, 0.35) * 0.09 + amb * 0.03;
      col = mix(deep, col, clamp(fr * 1.15, 0.0, 1.0));
      float gl = pow(max(dot(rd, sun), 0.0), 420.0);
      col += light * gl * 2.2 * (1.0-rain) * k.a;
      col = mix(col, dome(vec3(d.x, 0.02, d.z)), 1.0-exp(-dist * 0.028));
    }
    if(rain > 0.01) {
      vec2 q = p * vec2(1.0, 0.12);
      float a = 0.0;
      for(int i = 0;i < 4;i++) {
        float f = float(i), z = 16.0+f * 15.0;
        vec2 g = vec2(q.x * z + p.y * (1.2 + f * 0.3) + f * 3.7, q.y * z * 1.5 + t * (17.0-f * 2.5));
        vec2 id = floor(g);
        float h = hs(id + f * 31.0);
        vec2 e = fract(g) - vec2(0.2 + 0.6 * hs(id + 9.0), 0.5);
        a += step(0.72, h) * smoothstep(0.055, 0.0, abs(e.x)) * smoothstep(0.5, 0.1, abs(e.y)) * (1.0-f * 0.17);
      }
      col += a * (amb * 0.55 + flash * 0.25) * rain;
      col = mix(col, lo * 0.95 + amb * 0.12, rain * 0.2);
    }
    if(snow > 0.01) {
      float a = 0.0;
      for(int i = 0;i < 6;i++) {
        float f = float(i), z = 5.0+f * 5.0;
        vec2 g = p * z + vec2(sin(t * 0.5 + f) * 0.35 + f * 3.1, t * (1.5 + f * 0.16) * z * 0.09);
        vec2 id = floor(g);
        vec2 o = fract(g) - 0.5 - (vec2(hs(id + f * 17.0), hs(id + f * 17.0+5.0)) - 0.5) * 0.75;
        a += step(0.45, hs(id + f * 7.0)) * smoothstep(0.09 + f * 0.006, 0.02, length(o)) * (1.0-f * 0.12);
      }
      col += a * (amb * 1.3 + light * 0.35) * snow;
    }
    gl_FragColor = vec4(col + vec3(0.5, 0.6, 0.85) * flash * 0.1, 1.0);
  }`;

const SIZE = 48;

/** A block of noise that repeats in every direction: billowy cells, large to small. */
function cloudNoise(): THREE.Data3DTexture {
  const r = random(9);
  const cells = (n: number) => {
    const points = new Float32Array(n * n * n * 3).map(() => r());
    return (x: number, y: number, z: number) => {
      const [px, py, pz] = [x * n, y * n, z * n];
      const [cx, cy, cz] = [Math.floor(px), Math.floor(py), Math.floor(pz)];
      let nearest = 9;
      for (let i = -1; i < 2; i++) {
        for (let j = -1; j < 2; j++) {
          for (let k = -1; k < 2; k++) {
            const at = (((cx + i + n) % n) + n * (((cy + j + n) % n) + n * ((cz + k + n) % n))) * 3;
            const dx = cx + i + points[at]! - px;
            const dy = cy + j + points[at + 1]! - py;
            const dz = cz + k + points[at + 2]! - pz;
            nearest = Math.min(nearest, dx * dx + dy * dy + dz * dz);
          }
        }
      }
      return 1 - Math.min(1, Math.sqrt(nearest));
    };
  };
  const [large, medium, small] = [cells(4), cells(8), cells(16)];
  const data = new Uint8Array(SIZE ** 3);
  let i = 0;
  for (let z = 0; z < SIZE; z++) {
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const p = [x / SIZE, y / SIZE, z / SIZE] as const;
        const density = large(...p) * 0.6 + medium(...p) * 0.27 + small(...p) * 0.13 - 0.12;
        data[i++] = 255 * Math.min(1, Math.max(0, density * 1.35));
      }
    }
  }
  const texture = new THREE.Data3DTexture(data, SIZE, SIZE, SIZE);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

interface Weather {
  sun: THREE.Vector3;
  cover: number;
  thick: number;
  rain: number;
  snow: number;
  night: number;
  hi: THREE.Color;
  lo: THREE.Color;
  light: THREE.Color;
  amb: THREE.Color;
}

const direction = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).normalize();
const color = (hex: string, strength: number) => new THREE.Color(hex).multiplyScalar(strength);

/** hi and lo are the sky overhead and at the horizon; light is direct sun or moon, amb is what fills the shade. */
const WEATHER: Record<SkyLook, Weather> = {
  clear: {
    sun: direction(0.55, 0.42, -0.8),
    cover: 0.56,
    thick: 1,
    rain: 0,
    snow: 0,
    night: 0,
    hi: color("#2c6fc0", 0.8),
    lo: color("#a9cbe4", 0.72),
    light: color("#fff1dc", 1.25),
    amb: color("#a9c8ec", 0.5),
  },
  sunset: {
    sun: direction(0.32, 0.075, -1),
    cover: 0.6,
    thick: 1,
    rain: 0,
    snow: 0,
    night: 0,
    hi: color("#3a5688", 0.6),
    lo: color("#f0a26a", 0.85),
    light: color("#ff9a55", 2),
    amb: color("#8d86ad", 0.42),
  },
  overcast: {
    sun: direction(-0.2, 0.7, -0.5),
    cover: 0.78,
    thick: 1.2,
    rain: 0,
    snow: 0,
    night: 0,
    hi: color("#74879a", 0.6),
    lo: color("#b4c0c8", 0.66),
    light: color("#eef1f2", 0.72),
    amb: color("#9db0bf", 0.5),
  },
  rain: {
    sun: direction(-0.3, 0.6, -0.5),
    cover: 0.82,
    thick: 1.4,
    rain: 0.85,
    snow: 0,
    night: 0,
    hi: color("#5f6f7c", 0.55),
    lo: color("#9aa8b0", 0.62),
    light: color("#dfe6ea", 0.6),
    amb: color("#8fa0ac", 0.5),
  },
  storm: {
    sun: direction(-0.4, 0.5, -0.5),
    cover: 0.84,
    thick: 1.7,
    rain: 1,
    snow: 0,
    night: 0,
    hi: color("#232c36", 0.5),
    lo: color("#5a6672", 0.4),
    light: color("#b9c6d6", 0.3),
    amb: color("#5b6876", 0.3),
  },
  snow: {
    sun: direction(-0.3, 0.6, -0.5),
    cover: 0.8,
    thick: 1.2,
    rain: 0,
    snow: 1,
    night: 0,
    hi: color("#8496a6", 0.6),
    lo: color("#c3ccd3", 0.72),
    light: color("#eef2f5", 0.72),
    amb: color("#aab9c6", 0.55),
  },
  night: {
    sun: direction(0.42, 0.36, -0.8),
    cover: 0.55,
    thick: 1,
    rain: 0,
    snow: 0,
    night: 1,
    hi: color("#070d1c", 0.7),
    lo: color("#1c2c47", 0.6),
    light: color("#a9c0ea", 0.42),
    amb: color("#223250", 0.3),
  },
};
const NUMBERS = ["thick", "rain", "snow", "night"] as const;
const COLORS = ["hi", "lo", "light", "amb"] as const;

export default async function sky(load: Loaders): Promise<SceneHandle> {
  const u = {
    n3: { value: cloudNoise() },
    wn: { value: await load.texture("water.webp") },
    t: { value: 0 },
    asp: { value: 1 },
    shift: { value: 0 },
    yaw: { value: 0 },
    pitch: { value: 0 },
    flash: { value: 0 },
    sun: { value: new THREE.Vector3(0, 1, 0) },
    cover: { value: 0.5 },
    thick: { value: 1 },
    rain: { value: 0 },
    snow: { value: 0 },
    night: { value: 0 },
    hi: { value: new THREE.Color() },
    lo: { value: new THREE.Color() },
    light: { value: new THREE.Color() },
    amb: { value: new THREE.Color() },
  };
  const scene = new THREE.Scene();
  scene.add(screenMesh(screenPass(CLOUDS, u)));
  const goal = new THREE.Color();
  let first = true;

  return {
    scene,
    camera: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
    look: { resolution: 0.62, glow: 0.12, cut: 1.1, vignette: 0.35 },
    resize(width, height, shiftX) {
      u.asp.value = width / height;
      u.shift.value = shiftX * u.asp.value;
    },
    tick(t, dt, p) {
      const now = feed.sky ?? { look: "sunset" as const, cover: null, dark: false };
      const want = WEATHER[now.look];
      const k = first ? 1 : 1 - Math.exp(-dt * 1.6); // one sky melts into the next
      first = false;
      const open = now.look === "clear" || now.look === "sunset" || now.look === "night";
      const cover = open && now.cover !== null ? 0.46 + now.cover * 0.2 : want.cover;
      u.cover.value += (cover - u.cover.value) * k;
      for (const name of NUMBERS) u[name].value += (want[name] - u[name].value) * k;
      for (const name of COLORS) u[name].value.lerp(goal.copy(want[name]).multiplyScalar(now.dark ? 0.24 : 1), k);
      u.sun.value.lerp(want.sun, k).normalize();
      u.t.value = t;
      u.yaw.value = damp(u.yaw.value, p.x * 0.16, 2, dt);
      u.pitch.value = damp(u.pitch.value, -p.y * 0.06, 2, dt);
      // Lightning: a flicker, then a brighter flash that fades.
      const s = t % 4.3;
      u.flash.value = now.look !== "storm" ? 0 : s < 0.08 ? 9 : s > 0.16 && s < 0.55 ? 14 * Math.exp(-(s - 0.16) * 9) : 0;
    },
  };
}

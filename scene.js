// Procedural gothic cathedral rendered with Three.js + bloom.
// update(state) drives: warm lights, purple mood, neon pillars, stained glass.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

// ---------- Stained-glass / mosaic shader ----------
const MOSAIC_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const MOSAIC_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uIntensity;
  uniform float uColorful;   // 0 = warm amber glass, 1 = vivid mosaic
  uniform float uHue;
  uniform vec2  uScale;
  uniform float uRays;
  varying vec2 vUv;

  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }
  vec3 hsv(float h, float s, float v) {
    vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return v * mix(vec3(1.0), k, s);
  }
  void main() {
    vec2 p = vUv * uScale;
    vec2 i = floor(p), f = fract(p);
    float d1 = 8.0, d2 = 8.0;
    vec2 id = vec2(0.0);
    for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = hash2(i + g);
      o = 0.5 + 0.4 * sin(uTime * 0.25 + 6.2831 * o);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; id = i + g; }
      else if (d < d2) { d2 = d; }
    }
    float lead = smoothstep(0.02, 0.09, sqrt(d2) - sqrt(d1));
    vec2 h = hash2(id);

    // vivid palette around the current hue (pink / violet / blue / teal accents)
    float hue = uHue + (h.x - 0.5) * 0.35 + step(0.85, h.y) * 0.35;
    vec3 vivid = hsv(fract(hue), 0.75, 1.0);
    vec3 amber = hsv(0.08 + h.x * 0.06, 0.7, 0.6 + 0.4 * h.y);
    vec3 c = mix(amber, vivid, uColorful);

    float flick = 0.75 + 0.25 * sin(uTime * 1.7 + h.y * 30.0);
    vec3 col = c * lead * flick;

    // soft vertical light shafts through the glass
    float shaft = pow(max(0.0, 1.0 - abs(vUv.x - 0.5) * 2.0), 2.0)
                * (0.55 + 0.45 * sin(vUv.x * 37.0 + uTime * 0.8));
    col += hsv(uHue, 0.5, 1.0) * shaft * uRays;

    gl_FragColor = vec4(col * uIntensity, 1.0);
  }
`;

function mosaicMaterial(scale, extra = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0.2 },
      uColorful: { value: 0 },
      uHue: { value: 0.85 },
      uScale: { value: new THREE.Vector2(scale[0], scale[1]) },
      uRays: { value: 0 },
    },
    vertexShader: MOSAIC_VERT,
    fragmentShader: MOSAIC_FRAG,
    fog: false,
    ...extra,
  });
}

// ---------- Gothic pointed-arch helpers ----------
function archPoints(w, h, n = 18) {
  const r = w * 0.75;
  const cx = r - w / 2;
  const a = Math.sqrt(r * r - cx * cx);
  const sy = h - a; // springing height
  const th0 = Math.PI;
  const th1 = Math.acos(-cx / r);
  const left = [];
  for (let i = 0; i <= n; i++) {
    const th = th0 + (th1 - th0) * (i / n);
    left.push(new THREE.Vector2(cx + r * Math.cos(th), sy + r * Math.sin(th)));
  }
  const right = left.slice().reverse().map((p) => new THREE.Vector2(-p.x, p.y));
  return [new THREE.Vector2(-w / 2, 0), ...left, ...right.slice(1), new THREE.Vector2(w / 2, 0)];
}

function archShapeGeometry(w, h) {
  const geo = new THREE.ShapeGeometry(new THREE.Shape(archPoints(w, h)));
  // remap uv to 0..1 over the bounding box
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    uv.setXY(i, (pos.getX(i) + w / 2) / w, pos.getY(i) / h);
  }
  return geo;
}

function archTubeGeometry(w, h, radius) {
  const pts = archPoints(w, h, 24).map((p) => new THREE.Vector3(p.x, p.y, 0));
  const curve = new THREE.CatmullRomCurve3(pts);
  return new THREE.TubeGeometry(curve, 64, radius, 8, false);
}

// ---------- Scene ----------
export function createCathedral(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const bg = new THREE.Color(0x050307);
  scene.background = bg;
  scene.fog = new THREE.FogExp2(0x0a0610, 0.018);

  const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 200);
  const camBase = new THREE.Vector3(0, 3.4, 9);
  const lookAt = new THREE.Vector3(0, 5.6, -40);

  // Materials
  const stone = new THREE.MeshStandardMaterial({ color: 0x8a7766, roughness: 0.85 });
  const darkStone = new THREE.MeshStandardMaterial({ color: 0x3d322a, roughness: 0.95 });
  const wood = new THREE.MeshStandardMaterial({ color: 0x3a2213, roughness: 0.5 });
  const floorMat = new THREE.MeshStandardMaterial({ color: 0x2a1d15, roughness: 0.3, metalness: 0.15 });
  const carpetMat = new THREE.MeshStandardMaterial({ color: 0x9a0f18, roughness: 0.85, emissive: 0x250002 });
  const gold = new THREE.MeshStandardMaterial({ color: 0xc9a04a, metalness: 0.85, roughness: 0.3 });

  const NAVE = 4.6;   // half width of central nave (column line)
  const AISLE = 9.4;  // outer wall x
  const BAY = 4.2;
  const NB = 10;      // bays
  const Z0 = -1;
  const END = Z0 - NB * BAY - 3; // apse wall
  const LEN = -END + 12;

  const add = (geo, mat, x, y, z, ry = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.rotation.y = ry;
    scene.add(m);
    return m;
  };

  // Floor & carpet
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(AISLE * 2 + 2, LEN), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0, 10 - LEN / 2);
  scene.add(floor);

  const carpetLen = -END + 8;
  const carpet = new THREE.Mesh(new THREE.PlaneGeometry(2.4, carpetLen), carpetMat);
  carpet.rotation.x = -Math.PI / 2;
  carpet.position.set(0, 0.01, 8 - carpetLen / 2);
  scene.add(carpet);

  // Mosaic glow on the carpet (two hands mode)
  const carpetGlowMat = mosaicMaterial([6, 90], {
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const carpetGlow = new THREE.Mesh(new THREE.PlaneGeometry(3.2, carpetLen), carpetGlowMat);
  carpetGlow.rotation.x = -Math.PI / 2;
  carpetGlow.position.set(0, 0.02, 8 - carpetLen / 2);
  scene.add(carpetGlow);

  // Pews
  const seatGeo = new THREE.BoxGeometry(2.9, 0.12, 0.6);
  const backGeo = new THREE.BoxGeometry(2.9, 1.0, 0.1);
  const endGeo = new THREE.BoxGeometry(0.12, 1.15, 0.75);
  for (let z = 5; z > END + 9; z -= 2.5) {
    for (const s of [-1, 1]) {
      const x = s * 2.85;
      add(seatGeo, wood, x, 0.5, z);
      add(backGeo, wood, x, 0.95, z + 0.32);
      add(endGeo, wood, x - 1.45, 0.58, z + 0.05);
      add(endGeo, wood, x + 1.45, 0.58, z + 0.05);
    }
  }

  // Columns, arcades, shafts, vault ribs
  const colGeo = new THREE.CylinderGeometry(0.42, 0.48, 10, 14);
  const baseGeo = new THREE.BoxGeometry(1.15, 0.6, 1.15);
  const capGeo = new THREE.BoxGeometry(1.15, 0.45, 1.15);
  const shaftGeo = new THREE.CylinderGeometry(0.14, 0.14, 8, 8);
  const arcadeGeo = archTubeGeometry(BAY, 3.1, 0.24);
  const ribGeo = archTubeGeometry(NAVE * 2, 6.8, 0.2);
  const columns = [];
  for (let i = 0; i <= NB; i++) {
    const z = Z0 - i * BAY;
    for (const s of [-1, 1]) {
      const x = s * NAVE;
      add(colGeo, stone, x, 5, z);
      add(baseGeo, darkStone, x, 0.3, z);
      add(capGeo, stone, x, 10.15, z);
      add(shaftGeo, stone, x - s * 0.35, 14.4, z);
      columns.push({ x, z, s });
      if (i < NB) add(arcadeGeo, stone, x, 10.35, z - BAY / 2, Math.PI / 2);
    }
    add(ribGeo, stone, 0, 18.4, z);
  }

  // Upper nave walls (above the arcade) + aisle walls + ceilings
  const naveLen = NB * BAY + 6;
  for (const s of [-1, 1]) {
    add(new THREE.BoxGeometry(0.5, 12, naveLen), darkStone, s * (NAVE + 0.35), 19.6, Z0 - naveLen / 2 + 3);
    add(new THREE.BoxGeometry(0.5, 14, naveLen + 8), darkStone, s * AISLE, 7, Z0 - naveLen / 2 + 3);
  }
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(NAVE * 2 + 1, naveLen + 10), darkStone);
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(0, 25.2, Z0 - naveLen / 2 + 3);
  scene.add(ceil);
  for (const s of [-1, 1]) {
    const ac = new THREE.Mesh(new THREE.PlaneGeometry(AISLE - NAVE, naveLen + 8), darkStone);
    ac.rotation.x = Math.PI / 2;
    ac.position.set(s * (NAVE + AISLE) / 2, 13.4, Z0 - naveLen / 2 + 3);
    scene.add(ac);
  }

  // Windows: tall aisle windows (warm) + clerestory (mosaic)
  const sideWinMat = new THREE.MeshBasicMaterial({ color: 0xffb070, fog: false });
  const sideWinGeo = archShapeGeometry(1.5, 5.2);
  const clereMat = mosaicMaterial([3, 6]);
  const clereGeo = archShapeGeometry(2.0, 4.8);
  for (let i = 0; i < NB; i++) {
    const z = Z0 - i * BAY - BAY / 2;
    for (const s of [-1, 1]) {
      add(sideWinGeo, sideWinMat, s * (AISLE - 0.26), 3.2, z, -s * Math.PI / 2);
      add(clereGeo, clereMat, s * (NAVE + 0.09), 15.2, z, -s * Math.PI / 2);
    }
  }

  // Apse: back wall, big stained-glass window, altar
  add(new THREE.BoxGeometry(AISLE * 2 + 2, 30, 1), darkStone, 0, 15, END - 0.5);
  const altarWinMat = mosaicMaterial([9, 16]);
  add(archShapeGeometry(7, 14), altarWinMat, 0, 6.5, END + 0.02);
  const apseArch = archTubeGeometry(7.6, 14.4, 0.35);
  add(apseArch, gold, 0, 6.3, END + 0.1);
  add(new THREE.BoxGeometry(8, 0.4, 4), darkStone, 0, 0.2, END + 4);
  add(new THREE.BoxGeometry(6, 0.4, 3), darkStone, 0, 0.6, END + 3.5);
  add(new THREE.BoxGeometry(3.6, 1.3, 1.3), gold, 0, 1.45, END + 3);
  const candleMat = new THREE.MeshBasicMaterial({ color: 0xffc070 });
  for (let k = -3; k <= 3; k++) {
    if (k === 0) continue;
    add(new THREE.SphereGeometry(0.07, 8, 8), candleMat, k * 0.45, 2.35, END + 3);
  }

  // Chandeliers
  const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffb060, fog: false });
  const chandelierZ = [-8, -21, -34];
  for (const cz of chandelierZ) {
    const g = new THREE.Group();
    g.position.set(0, 12.5, cz);
    for (let r = 0; r < 2; r++) {
      const rad = 1.3 - r * 0.6;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(rad, 0.04, 6, 40), gold);
      ring.rotation.x = Math.PI / 2;
      ring.position.y = r * 0.7;
      g.add(ring);
      const n = 14 - r * 6;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const b = new THREE.Mesh(new THREE.SphereGeometry(0.08, 8, 8), bulbMat);
        b.position.set(Math.cos(a) * rad, r * 0.7 + 0.12, Math.sin(a) * rad);
        g.add(b);
      }
    }
    const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 12, 4), gold);
    chain.position.y = 6.5;
    g.add(chain);
    scene.add(g);
  }

  // ---------- Lights ----------
  const hemi = new THREE.HemisphereLight(0xffc89a, 0x140a08, 0.4);
  scene.add(hemi);

  const warmLights = [];
  for (const cz of chandelierZ) {
    const l = new THREE.PointLight(0xffa860, 0, 30, 1.3);
    l.position.set(0, 12, cz);
    scene.add(l);
    warmLights.push(l);
  }
  for (const s of [-1, 1]) {
    for (const z of [-4, -18, -32]) {
      const l = new THREE.PointLight(0xffb878, 0, 18, 1.4);
      l.position.set(s * (AISLE - 1.2), 4.5, z);
      scene.add(l);
      warmLights.push(l);
    }
  }

  const neonLights = [];
  for (const s of [-1, 1]) {
    for (const z of [-2, -13, -26, -38]) {
      const l = new THREE.PointLight(0xff30c0, 0, 16, 1.4);
      l.position.set(s * (NAVE - 0.8), 3.5, z);
      scene.add(l);
      neonLights.push(l);
    }
  }

  const glassLight = new THREE.PointLight(0x8a5bff, 0, 40, 1.2);
  glassLight.position.set(0, 7, END + 4);
  scene.add(glassLight);

  // ---------- Neon pillars ----------
  const shellGeo = new THREE.CylinderGeometry(0.56, 0.56, 1, 20, 1, true);
  shellGeo.translate(0, 0.5, 0);
  const edgeGeo = new THREE.BoxGeometry(0.07, 1, 0.07);
  edgeGeo.translate(0, 0.5, 0);
  const capRingGeo = new THREE.TorusGeometry(0.56, 0.05, 6, 24);
  const neonShellMat = new THREE.MeshBasicMaterial({
    color: 0xff30c0,
    transparent: true,
    opacity: 0.22,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    fog: false,
  });
  const neonEdgeMat = new THREE.MeshBasicMaterial({ color: 0xff60e0, fog: false });

  const rand = mulberry32(7);
  const pillars = columns.map((c) => {
    const g = new THREE.Group();
    g.position.set(c.x, 0, c.z);
    const shell = new THREE.Mesh(shellGeo, neonShellMat);
    g.add(shell);
    const edges = [];
    for (let k = 0; k < 4; k++) {
      const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
      const e = new THREE.Mesh(edgeGeo, neonEdgeMat);
      e.position.set(Math.cos(a) * 0.56, 0, Math.sin(a) * 0.56);
      g.add(e);
      edges.push(e);
    }
    const cap = new THREE.Mesh(capRingGeo, neonEdgeMat);
    cap.rotation.x = Math.PI / 2;
    g.add(cap);
    g.visible = false;
    scene.add(g);
    return {
      group: g, shell, edges, cap,
      delay: rand() * 0.55,
      partial: 0.35 + rand() * 0.65,
      h: 0,
    };
  });

  // ---------- Post-processing ----------
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.9, 0.55, 0.78);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  function resize() {
    const w = container.clientWidth || 1;
    const h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  new ResizeObserver(resize).observe(container);

  // ---------- Per-frame update ----------
  const warmCol = new THREE.Color(0xffc08a);
  const purpleCol = new THREE.Color(0x7a3cff);
  const tmp = new THREE.Color();
  const neonCol = new THREE.Color();
  const mosaics = [clereMat, altarWinMat, carpetGlowMat];

  // ---------- Effect: floating sparks / fireflies (V sign, hand wave burst) ----------
  const N_SPARKS = 1800;
  const sparkPos = new Float32Array(N_SPARKS * 3);
  const sparkSeed = new Float32Array(N_SPARKS);
  for (let i = 0; i < N_SPARKS; i++) {
    sparkPos[i * 3] = (rand() * 2 - 1) * (AISLE - 0.8);
    sparkPos[i * 3 + 1] = rand() * 22;
    sparkPos[i * 3 + 2] = 6 - rand() * 46;
    sparkSeed[i] = rand();
  }
  const sparkGeo = new THREE.BufferGeometry();
  sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
  sparkGeo.setAttribute('aSeed', new THREE.BufferAttribute(sparkSeed, 1));
  const sparkMat = new THREE.ShaderMaterial({
    uniforms: {
      uColorA: { value: new THREE.Color() },
      uColorB: { value: new THREE.Color(1.0, 0.75, 0.4) },
      uOpacity: { value: 0 },
      uSize: { value: 1 },
      uTime: { value: 0 },
    },
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uSize, uTime;
      varying float vTw, vSeed;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        vTw = 0.5 + 0.5 * sin(uTime * 3.0 + aSeed * 40.0);
        vSeed = aSeed;
        gl_PointSize = uSize * (0.5 + aSeed) * (140.0 / -mv.z);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColorA, uColorB;
      uniform float uOpacity;
      varying float vTw, vSeed;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d);
        a *= a;
        vec3 c = mix(uColorA, uColorB, step(0.6, vSeed));
        gl_FragColor = vec4(c * (1.2 + vTw), a * uOpacity * (0.35 + 0.65 * vTw));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const sparks = new THREE.Points(sparkGeo, sparkMat);
  sparks.frustumCulled = false;
  scene.add(sparks);

  // ---------- Effect: laser beams (pointing finger, disco) ----------
  const N_LASERS = 10;
  const laserOrigin = new THREE.Vector3(0, 13.5, END + 1.5);
  const coreGeo = new THREE.CylinderGeometry(0.035, 0.035, 1, 6, 1, true);
  coreGeo.translate(0, 0.5, 0);
  const haloGeo = new THREE.CylinderGeometry(0.22, 0.22, 1, 8, 1, true);
  haloGeo.translate(0, 0.5, 0);
  const lasers = [];
  for (let i = 0; i < N_LASERS; i++) {
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    });
    const haloMat = coreMat.clone();
    const g = new THREE.Group();
    g.add(new THREE.Mesh(coreGeo, coreMat), new THREE.Mesh(haloGeo, haloMat));
    g.position.copy(laserOrigin);
    g.visible = false;
    scene.add(g);
    lasers.push({ g, coreMat, haloMat });
  }
  const laserTarget = new THREE.Vector3();
  const laserDir = new THREE.Vector3();
  const UP = new THREE.Vector3(0, 1, 0);

  // ---------- Effect: shockwave rings on the floor (fist) ----------
  const shockGeo = new THREE.RingGeometry(0.92, 1, 96);
  shockGeo.rotateX(-Math.PI / 2);
  const shocks = [];
  for (let i = 0; i < 3; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
      side: THREE.DoubleSide, fog: false,
    });
    const m = new THREE.Mesh(shockGeo, mat);
    m.position.set(0, 0.06, -14);
    m.visible = false;
    scene.add(m);
    shocks.push({ m, mat, age: 99 });
  }
  let flash = 0;
  let shockIdx = 0;
  function shock() {
    const s = shocks[shockIdx++ % shocks.length];
    s.age = 0;
    flash = 1;
  }

  const discoCol = new THREE.Color();
  let lastT = 0;

  function update(s, t) {
    const dt = Math.min(0.05, Math.max(0, t - lastT));
    lastT = t;
    const disco = s.disco || 0;
    const laser = s.laser || 0;
    const sparkLvl = s.sparks || 0;
    const burst = s.burst || 0;
    const { warm, neon, glass, parallax } = s;
    // disco cycles the colour wheel; laser / disco also darken the room
    const hue = THREE.MathUtils.lerp(s.hue, (t * 0.18) % 1, disco);
    const mood = Math.max(s.mood, disco, laser * 0.8);
    const calm = 1 - mood;
    flash = Math.max(0, flash - dt * 2.2);

    // camera drift + slight parallax from hand position
    camera.position.set(
      camBase.x + Math.sin(t * 0.15) * 0.25 + parallax * 0.8,
      camBase.y + Math.sin(t * 0.21) * 0.08,
      camBase.z,
    );
    camera.lookAt(lookAt);

    // global tint: warm -> purple mood
    tmp.copy(warmCol).lerp(purpleCol, mood);
    hemi.color.copy(tmp);
    hemi.intensity = 0.1 + warm * 0.45 * calm + mood * 0.1 + glass * 0.05;
    scene.fog.color.setRGB(0.04, 0.025, 0.035).lerp(new THREE.Color(0.07, 0.02, 0.1), mood);

    const warmI = (0.25 + warm * 1.0) * (1 - mood * 0.9);
    for (const l of warmLights) l.intensity = warmI * 32;
    bulbMat.color.setRGB(1.0, 0.68, 0.36).multiplyScalar(0.15 + warmI * 2.2);
    sideWinMat.color.copy(tmp).multiplyScalar(0.08 + warmI * 1.4 + glass * 0.6 * mood);
    stone.emissive.copy(tmp).multiplyScalar(0.01 + glass * 0.03);

    neonCol.setHSL(hue, 1.0, 0.55);
    for (const l of neonLights) {
      l.color.copy(neonCol);
      l.intensity = neon * (32 - glass * 14);
    }
    neonShellMat.color.copy(neonCol).multiplyScalar(0.7);
    neonEdgeMat.color.copy(neonCol).multiplyScalar(2.0);

    for (const p of pillars) {
      const raw = THREE.MathUtils.smoothstep(neon, p.delay, p.delay + 0.45);
      const target = raw * THREE.MathUtils.lerp(p.partial, 1, glass);
      p.h += (target - p.h) * 0.15;
      const H = p.h * 10.2;
      p.group.visible = H > 0.05;
      p.shell.scale.y = H;
      for (const e of p.edges) e.scale.y = H;
      p.cap.position.y = H;
    }

    // stained glass / mosaics
    for (const m of mosaics) {
      m.uniforms.uTime.value = t;
      m.uniforms.uHue.value = hue;
      m.uniforms.uColorful.value = Math.max(glass, mood * 0.6);
    }
    clereMat.uniforms.uIntensity.value = 0.12 + warmI * 0.6 + glass * 1.1;
    altarWinMat.uniforms.uIntensity.value = 0.2 + warmI * 0.7 + glass * 1.3 + neon * 0.2;
    altarWinMat.uniforms.uRays.value = glass * 0.35;
    carpetGlowMat.uniforms.uIntensity.value = glass * 0.55;
    carpetMat.color.setRGB(0.6, 0.06, 0.09).lerp(new THREE.Color(0.35, 0.05, 0.4), glass);
    glassLight.color.setHSL(hue - 0.08, 0.8, 0.6);
    glassLight.intensity = glass * 45 + warmI * 8;

    // --- sparks ---
    const sparkOpacity = Math.min(1, sparkLvl * 0.9 + burst * 0.9);
    sparks.visible = sparkOpacity > 0.01;
    if (sparks.visible) {
      const speed = 0.5 + sparkLvl * 2.0 + burst * 9;
      for (let i = 0; i < N_SPARKS; i++) {
        const sd = sparkSeed[i];
        sparkPos[i * 3] += Math.sin(t * 0.7 + sd * 50) * dt * (0.4 + burst * 3) * (sd - 0.5) * 2;
        let y = sparkPos[i * 3 + 1] + speed * dt * (0.4 + sd);
        if (y > 22) y -= 22;
        sparkPos[i * 3 + 1] = y;
      }
      sparkGeo.attributes.position.needsUpdate = true;
      sparkMat.uniforms.uTime.value = t;
      sparkMat.uniforms.uOpacity.value = sparkOpacity;
      sparkMat.uniforms.uSize.value = (1 + burst * 1.2) * renderer.getPixelRatio();
      sparkMat.uniforms.uColorA.value.copy(neonCol);
    }

    // --- lasers ---
    const laserLvl = Math.max(laser, disco);
    for (let i = 0; i < N_LASERS; i++) {
      const L = lasers[i];
      L.g.visible = laserLvl > 0.01;
      if (!L.g.visible) continue;
      const k = i - (N_LASERS - 1) / 2;
      laserTarget.set(
        s.aimX * 14 + k * (1.4 + disco * 2.5) + disco * Math.sin(t * 1.9 + i * 0.8) * 7,
        2 + s.aimY * 9 + disco * Math.cos(t * 1.4 + i * 1.3) * 5,
        8,
      );
      laserDir.subVectors(laserTarget, laserOrigin);
      const len = laserDir.length();
      L.g.quaternion.setFromUnitVectors(UP, laserDir.normalize());
      L.g.scale.set(1, len, 1);
      if (disco > 0.5 && i % 2) discoCol.setHSL((hue + 0.5) % 1, 1, 0.6);
      else discoCol.setHSL(hue, 1, 0.6);
      const strobe = disco > 0.3 ? (Math.sin(t * 14 + i) > -0.2 ? 1 : 0.15) : 1;
      L.coreMat.color.copy(discoCol).multiplyScalar(3);
      L.coreMat.opacity = laserLvl * strobe;
      L.haloMat.color.copy(discoCol);
      L.haloMat.opacity = laserLvl * 0.18 * strobe;
    }

    // --- shockwaves ---
    for (const sh of shocks) {
      sh.age += dt;
      const life = 1.6;
      sh.m.visible = sh.age < life;
      if (!sh.m.visible) continue;
      const p = sh.age / life;
      const r = 1 + p * 32;
      sh.m.scale.set(r, 1, r);
      sh.mat.color.copy(neonCol).multiplyScalar(3);
      sh.mat.opacity = (1 - p) * (1 - p);
    }
    neonEdgeMat.color.multiplyScalar(1 + flash * 1.5);
    hemi.intensity += flash * 0.6;
    if (flash > 0) {
      camera.position.x += (Math.random() - 0.5) * flash * 0.25;
      camera.position.y += (Math.random() - 0.5) * flash * 0.25;
    }

    const strobeExp = disco > 0.3 && Math.sin(t * 9) > 0.85 ? 0.6 * disco : 0;
    renderer.toneMappingExposure = 0.85 + warm * 0.2 * calm + flash * 0.5 + strobeExp;
    bloom.strength = 0.55 + neon * 0.35 + glass * 0.1 + flash * 0.8 + laserLvl * 0.25;

    composer.render();
  }

  return { update, shock };
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

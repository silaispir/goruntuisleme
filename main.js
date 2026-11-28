import { createCathedral } from './scene.js';

const MP_VERSION = '0.10.14';
const MP_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const $ = (id) => document.getElementById(id);
const video = $('video');
const camCanvas = $('camCanvas');
const overlay = $('overlay');
const camCtx = camCanvas.getContext('2d');
const ovCtx = overlay.getContext('2d');
const gestureTag = $('gesture');
const statusEl = $('status');

const cathedral = createCathedral($('scene'));

// Smoothed state that drives the scene
const state = {
  warm: 0.3, mood: 0, neon: 0, glass: 0, hue: 0.88, parallax: 0,
  sparks: 0, laser: 0, disco: 0, aimX: 0, aimY: 0, burst: 0,
};
const target = { ...state };

let handLandmarker = null;
let mode = 'idle'; // idle | camera | demo
let lastVideoTime = -1;
let hands = [];
let kinds = [];

// ---------- Gesture recognition ----------
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, (a.z - b.z) * 0.5);

function fingers(lm) {
  const palm = dist(lm[0], lm[9]) || 1e-3;
  const ext = (tip, pip) => dist(lm[tip], lm[0]) > dist(lm[pip], lm[0]) * 1.12;
  return {
    // thumb counts as extended when it is fairly straight and not tucked against the index knuckle
    thumb:
      dist(lm[2], lm[4]) / (dist(lm[2], lm[3]) + dist(lm[3], lm[4])) > 0.85 &&
      dist(lm[4], lm[5]) > palm * 0.4,
    index: ext(8, 6),
    middle: ext(12, 10),
    ring: ext(16, 14),
    pinky: ext(20, 18),
  };
}

function classify(lm) {
  const f = fingers(lm);
  const count = Object.values(f).filter(Boolean).length;
  const { thumb, index, middle, ring, pinky } = f;
  let kind = 'other';
  if (index && thumb && !middle && !ring && !pinky) kind = 'L';
  else if (index && pinky && !middle && !ring) kind = 'rock';
  else if (index && middle && !ring && !pinky) kind = 'V';
  else if (index && !thumb && !middle && !ring && !pinky) kind = 'point';
  else if (index && middle && ring && pinky) kind = 'open';
  else if (!index && !middle && !ring && !pinky) kind = 'fist';
  return { kind, count };
}

// fist must be held a few frames before it fires, then has a cooldown
let fistFrames = 0;
let lastShock = 0;
// wrist history for "wave" detection
const prevWrist = [];

function targetsFromHands(list, now) {
  const g = list.map(classify);
  kinds = g.map((x) => x.kind);
  const has = (k) => kinds.includes(k);
  const handOf = (k) => list[kinds.indexOf(k)];
  const opens = list.filter((_, i) => kinds[i] === 'open');
  const hasL = has('L');

  if (hasL) {
    target.warm = 1;
    target.mood = 0;
    target.neon = 0;
    target.glass = 0;
  } else {
    target.warm = 0.3;
    if (opens.length) target.mood = 1; // sticky until next L
    if (opens.length >= 2) {
      target.neon = 1;
      target.glass = 1;
    } else if (opens.length === 1) {
      // higher hand -> taller pillars
      const y = opens[0][0].y;
      target.neon = 0.45 + 0.3 * clamp(1 - y, 0, 1);
      target.glass = 0;
    } else {
      const fingersUp = g.reduce((s, x) => s + x.count, 0);
      target.neon = Math.min(0.4, fingersUp * 0.06);
      target.glass = 0;
    }
  }

  // ✌️ sparks, ☝️ laser (aimed by the fingertip), 🤘 disco
  target.sparks = has('V') ? 1 : 0;
  target.disco = has('rock') ? 1 : 0;
  target.laser = has('point') ? 1 : 0;
  if (has('point')) {
    const tip = handOf('point')[8];
    target.aimX = clamp((0.5 - tip.x) * 2.2, -1.2, 1.2); // mirrored
    target.aimY = clamp((0.5 - tip.y) * 2.2, -1, 1.2);
  } else {
    target.aimX = 0;
    target.aimY = 0;
  }

  // ✊ fist -> shockwave
  fistFrames = has('fist') ? fistFrames + 1 : 0;
  if (fistFrames === 4 && now - lastShock > 700) {
    lastShock = now;
    cathedral.shock();
    const w = handOf('fist')[9];
    camShocks.push({ x: w.x, y: w.y, t0: now });
  }

  // 👋 fast hand movement -> spark burst
  list.forEach((lm, i) => {
    const w = lm[0];
    const p = prevWrist[i];
    if (p) {
      const dt = Math.max(1, now - p.t) / 1000;
      const v = Math.hypot(w.x - p.x, w.y - p.y) / dt;
      if (v > 2.2) state.burst = Math.min(1, state.burst + 0.35);
    }
    prevWrist[i] = { x: w.x, y: w.y, t: now };
  });
  prevWrist.length = list.length;

  // two hands: spread controls color (pink <-> violet/blue)
  if (opens.length >= 2) {
    const spread = Math.abs(opens[0][0].x - opens[1][0].x);
    target.hue = lerp(0.92, 0.7, clamp((spread - 0.25) / 0.45, 0, 1));
  } else {
    target.hue = 0.88;
  }

  // parallax from mean hand x (mirrored)
  target.parallax = list.length ? 0.5 - list.reduce((s, l) => s + l[9].x, 0) / list.length : 0;

  gestureTag.textContent = hasL
    ? 'L → ışıklar açık'
    : has('rock')
      ? '🤘 → disko modu'
      : has('point')
        ? '☝️ → lazerler'
        : has('V')
          ? '✌️ → kıvılcımlar'
          : has('fist')
            ? '✊ → şok dalgası'
            : opens.length >= 2
              ? 'İki açık el → vitray'
              : opens.length === 1
                ? 'Açık el → neon sütunlar'
                : list.length
                  ? `${list.length} el algılandı`
                  : 'El bekleniyor…';
}

// ---------- Demo mode (no camera) ----------
const DEMO_LEN = 30;
let demoShockCycle = -1;
function demoTargets(t) {
  const c = t % DEMO_LEN;
  const cycle = Math.floor(t / DEMO_LEN);
  Object.assign(target, { sparks: 0, laser: 0, disco: 0, aimX: 0, aimY: 0 });
  if (c < 4) {
    Object.assign(target, { warm: 1, mood: 0, neon: 0, glass: 0, hue: 0.88 });
    gestureTag.textContent = 'Demo · L → ışıklar';
  } else if (c < 5.5) {
    Object.assign(target, { warm: 0.3, mood: 1, neon: 0.25, glass: 0 });
    gestureTag.textContent = 'Demo · birkaç parmak';
  } else if (c < 9) {
    Object.assign(target, { warm: 0.3, mood: 1, neon: 0.7, glass: 0, hue: 0.88 });
    gestureTag.textContent = 'Demo · açık el → neon';
  } else if (c < 14) {
    target.neon = 1;
    target.glass = 1;
    target.hue = lerp(0.92, 0.72, (Math.sin((c - 9) * 0.9) + 1) / 2);
    gestureTag.textContent = 'Demo · iki el → vitray';
  } else if (c < 17.5) {
    Object.assign(target, { neon: 0.4, glass: 0, sparks: 1, hue: 0.88 });
    gestureTag.textContent = 'Demo · ✌️ → kıvılcımlar';
  } else if (c < 21.5) {
    Object.assign(target, { neon: 0.2, laser: 1, aimX: Math.sin(c * 1.3) * 0.9, aimY: Math.cos(c * 0.9) * 0.5 });
    gestureTag.textContent = 'Demo · ☝️ → lazerler';
  } else if (c < 23.5) {
    target.neon = 0.6;
    if (demoShockCycle !== cycle) {
      demoShockCycle = cycle;
      cathedral.shock();
    }
    gestureTag.textContent = 'Demo · ✊ → şok dalgası';
  } else if (c < 28) {
    Object.assign(target, { neon: 0.8, disco: 1 });
    gestureTag.textContent = 'Demo · 🤘 → disko modu';
  } else {
    Object.assign(target, { neon: 0, glass: 0 });
    gestureTag.textContent = 'Demo · eller indi';
  }
  target.parallax = Math.sin(t * 0.4) * 0.15;
}

// ---------- Webcam panel drawing ----------
function fitCanvas(c) {
  const r = c.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio, 2);
  const w = Math.round(r.width * dpr);
  const h = Math.round(r.height * dpr);
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
}

function coverRect(vw, vh, cw, ch) {
  const s = Math.max(cw / vw, ch / vh);
  const dw = vw * s;
  const dh = vh * s;
  return { ox: (cw - dw) / 2, oy: (ch - dh) / 2, dw, dh };
}

const TIPS = [4, 8, 12, 16, 20];
const trails = []; // per hand: per tip: [{x, y, t}] in landmark space
const camShocks = []; // fist rings on the webcam panel
const camSparks = []; // little particles flying off fingertips

function hsl(h, l = 60, a = 1) {
  return `hsla(${Math.round(((h % 1) + 1) % 1 * 360)}, 100%, ${l}%, ${a})`;
}

function drawCam(now, dt) {
  fitCanvas(camCanvas);
  fitCanvas(overlay);
  const cw = camCanvas.width;
  const ch = camCanvas.height;
  ovCtx.clearRect(0, 0, overlay.width, overlay.height);

  if (mode !== 'camera' || !video.videoWidth) {
    camCtx.fillStyle = '#020403';
    camCtx.fillRect(0, 0, cw, ch);
    return;
  }

  const { ox, oy, dw, dh } = coverRect(video.videoWidth, video.videoHeight, cw, ch);
  camCtx.save();
  camCtx.translate(cw, 0);
  camCtx.scale(-1, 1); // mirror
  camCtx.drawImage(video, ox, oy, dw, dh);
  camCtx.restore();

  const k = overlay.width / cw;
  const P = (p) => [(ox + (1 - p.x) * dw) * k, (oy + p.y * dh) * k];
  const r = Math.max(2.5, overlay.width / 220);
  const hue = state.disco > 0.5 ? (now / 1000) * 0.18 : state.hue;

  // update fingertip trails
  hands.forEach((lm, h) => {
    trails[h] ??= TIPS.map(() => []);
    TIPS.forEach((tip, j) => trails[h][j].push({ x: lm[tip].x, y: lm[tip].y, t: now }));
  });
  trails.length = hands.length;
  for (const hand of trails) for (const tr of hand) while (tr.length && now - tr[0].t > 450) tr.shift();

  ovCtx.save();
  ovCtx.globalCompositeOperation = 'lighter';
  ovCtx.lineCap = 'round';
  // neon trails
  for (const hand of trails) {
    for (const tr of hand) {
      for (let i = 1; i < tr.length; i++) {
        const a = 1 - (now - tr[i].t) / 450;
        const [x0, y0] = P(tr[i - 1]);
        const [x1, y1] = P(tr[i]);
        ovCtx.strokeStyle = hsl(hue + i * 0.01, 60, a * 0.8);
        ovCtx.lineWidth = r * 1.6 * a;
        ovCtx.beginPath();
        ovCtx.moveTo(x0, y0);
        ovCtx.lineTo(x1, y1);
        ovCtx.stroke();
      }
    }
  }

  // sparks flying off the fingertips (✌️ or burst)
  const emit = state.sparks * 2 + state.burst * 6;
  hands.forEach((lm) => {
    for (const tip of [8, 12]) {
      let n = emit;
      while (n > 0) {
        if (Math.random() < n) {
          camSparks.push({
            x: lm[tip].x, y: lm[tip].y,
            vx: (Math.random() - 0.5) * 0.25, vy: -0.1 - Math.random() * 0.25,
            life: 1, hue: Math.random() < 0.4 ? 0.1 : hue,
          });
        }
        n -= 1;
      }
    }
  });
  for (let i = camSparks.length - 1; i >= 0; i--) {
    const s = camSparks[i];
    s.x += s.vx * dt;
    s.y += s.vy * dt;
    s.vy += 0.15 * dt;
    s.life -= dt * 1.3;
    if (s.life <= 0) { camSparks.splice(i, 1); continue; }
    const [x, y] = P(s);
    ovCtx.fillStyle = hsl(s.hue, 65, s.life);
    ovCtx.beginPath();
    ovCtx.arc(x, y, r * 0.7 * s.life + 0.5, 0, Math.PI * 2);
    ovCtx.fill();
  }

  // fist shock rings
  for (let i = camShocks.length - 1; i >= 0; i--) {
    const s = camShocks[i];
    const p = (now - s.t0) / 700;
    if (p >= 1) { camShocks.splice(i, 1); continue; }
    const [x, y] = P(s);
    ovCtx.strokeStyle = hsl(hue, 65, (1 - p) * 0.9);
    ovCtx.lineWidth = r * 1.5 * (1 - p) + 1;
    ovCtx.beginPath();
    ovCtx.arc(x, y, r * 4 + p * overlay.width * 0.25, 0, Math.PI * 2);
    ovCtx.stroke();
  }
  ovCtx.restore();

  hands.forEach((lm, h) => {
    // thin white "rays" from the wrist and from thumb tip to fingertips
    ovCtx.strokeStyle = 'rgba(255,255,255,0.55)';
    ovCtx.lineWidth = Math.max(1, r * 0.35);
    ovCtx.beginPath();
    for (const t of TIPS) {
      const [x0, y0] = P(lm[0]);
      const [x1, y1] = P(lm[t]);
      ovCtx.moveTo(x0, y0);
      ovCtx.lineTo(x1, y1);
    }
    const [tx, ty] = P(lm[4]);
    for (const t of TIPS.slice(1)) {
      const [x1, y1] = P(lm[t]);
      ovCtx.moveTo(tx, ty);
      ovCtx.lineTo(x1, y1);
    }
    ovCtx.stroke();

    // ☝️ laser sight from the index fingertip
    if (kinds[h] === 'point') {
      const [x0, y0] = P(lm[5]);
      const [x1, y1] = P(lm[8]);
      const dx = x1 - x0, dy = y1 - y0;
      const len = Math.hypot(dx, dy) || 1;
      ovCtx.save();
      ovCtx.globalCompositeOperation = 'lighter';
      ovCtx.strokeStyle = hsl(hue, 65, 0.9);
      ovCtx.shadowColor = hsl(hue, 60, 1);
      ovCtx.shadowBlur = r * 4;
      ovCtx.lineWidth = r * 0.8;
      ovCtx.beginPath();
      ovCtx.moveTo(x1, y1);
      ovCtx.lineTo(x1 + (dx / len) * overlay.width, y1 + (dy / len) * overlay.width);
      ovCtx.stroke();
      ovCtx.restore();
    }

    // magenta landmark dots
    for (const p of lm) {
      const [x, y] = P(p);
      ovCtx.beginPath();
      ovCtx.arc(x, y, r, 0, Math.PI * 2);
      ovCtx.fillStyle = '#ff1fb4';
      ovCtx.shadowColor = '#ff1fb4';
      ovCtx.shadowBlur = r * 2;
      ovCtx.fill();
    }
    ovCtx.shadowBlur = 0;
  });
}

// ---------- Main loop ----------
let prev = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - prev) / 1000);
  prev = now;
  const t = now / 1000;

  if (mode === 'camera' && handLandmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime;
    const res = handLandmarker.detectForVideo(video, now);
    hands = res.landmarks || [];
    targetsFromHands(hands, now);
  } else if (mode === 'demo') {
    demoTargets(t);
  }

  approach('warm', 2.5, dt);
  approach('mood', 1.5, dt);
  approach('neon', 2.2, dt);
  approach('glass', 1.3, dt);
  approach('hue', 2.0, dt);
  approach('parallax', 2.0, dt);
  approach('sparks', 2.0, dt);
  approach('laser', 4.0, dt);
  approach('disco', 2.5, dt);
  approach('aimX', 8.0, dt);
  approach('aimY', 8.0, dt);
  state.burst *= Math.exp(-2.5 * dt);

  drawCam(now, dt);
  cathedral.update(state, t);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

function approach(key, rate, dt) {
  state[key] += (target[key] - state[key]) * (1 - Math.exp(-rate * dt));
}

// ---------- Startup ----------
async function loadHandLandmarker() {
  const { FilesetResolver, HandLandmarker } = await import(`${MP_URL}/vision_bundle.mjs`);
  const fileset = await FilesetResolver.forVisionTasks(`${MP_URL}/wasm`);
  const opts = (delegate) => ({
    baseOptions: { modelAssetPath: MODEL_URL, delegate },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.5,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
  try {
    return await HandLandmarker.createFromOptions(fileset, opts('GPU'));
  } catch {
    return await HandLandmarker.createFromOptions(fileset, opts('CPU'));
  }
}

async function startCamera() {
  const btn = $('startBtn');
  btn.disabled = true;
  statusEl.textContent = 'Kamera açılıyor…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    video.srcObject = stream;
    await video.play();
    statusEl.textContent = 'El takip modeli yükleniyor…';
    handLandmarker = await loadHandLandmarker();
    mode = 'camera';
    $('intro').classList.add('hidden');
  } catch (err) {
    console.error(err);
    statusEl.textContent = 'Kamera açılamadı: ' + (err.message || err.name) + ' — Demo modunu deneyebilirsin.';
    btn.disabled = false;
  }
}

function startDemo() {
  mode = 'demo';
  $('intro').classList.add('hidden');
}

$('startBtn').addEventListener('click', startCamera);
$('demoBtn').addEventListener('click', startDemo);
if (new URLSearchParams(location.search).has('demo')) startDemo();

function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

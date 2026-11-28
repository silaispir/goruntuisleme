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
const state = { warm: 0.3, mood: 0, neon: 0, glass: 0, hue: 0.88, parallax: 0 };
const target = { ...state };

let handLandmarker = null;
let mode = 'idle'; // idle | camera | demo
let lastVideoTime = -1;
let hands = [];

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
  let kind = 'other';
  if (f.index && f.thumb && !f.middle && !f.ring && !f.pinky) kind = 'L';
  else if (f.index && f.middle && f.ring && f.pinky) kind = 'open';
  else if (count === 0) kind = 'fist';
  return { kind, count };
}

function targetsFromHands(list) {
  const g = list.map(classify);
  const opens = list.filter((_, i) => g[i].kind === 'open');
  const hasL = g.some((x) => x.kind === 'L');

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
      // partial: a few fingers raise a few pillars
      const fingersUp = g.reduce((s, x) => s + x.count, 0);
      target.neon = Math.min(0.4, fingersUp * 0.06);
      target.glass = 0;
    }
  }

  // two hands: spread controls color (pink <-> violet/blue)
  if (opens.length >= 2) {
    const spread = Math.abs(opens[0][0].x - opens[1][0].x);
    target.hue = lerp(0.92, 0.7, clamp((spread - 0.25) / 0.45, 0, 1));
  } else {
    target.hue = 0.88;
  }

  // parallax from mean hand x (mirrored)
  target.parallax = list.length ? 0.5 - list.reduce((s, l) => s + l[9].x, 0) / list.length : 0;

  const label = hasL
    ? 'L → ışıklar açık'
    : opens.length >= 2
      ? 'İki açık el → vitray'
      : opens.length === 1
        ? 'Açık el → neon sütunlar'
        : list.length
          ? `${list.length} el algılandı`
          : 'El bekleniyor…';
  gestureTag.textContent = label;
}

// ---------- Demo mode (no camera) ----------
function demoTargets(t) {
  const c = t % 18;
  if (c < 4) {
    Object.assign(target, { warm: 1, mood: 0, neon: 0, glass: 0, hue: 0.88 });
    gestureTag.textContent = 'Demo · L → ışıklar';
  } else if (c < 5.5) {
    Object.assign(target, { warm: 0.3, mood: 1, neon: 0.25, glass: 0 });
    gestureTag.textContent = 'Demo · birkaç parmak';
  } else if (c < 9) {
    Object.assign(target, { warm: 0.3, mood: 1, neon: 0.7, glass: 0, hue: 0.88 });
    gestureTag.textContent = 'Demo · açık el → neon';
  } else if (c < 16) {
    target.neon = 1;
    target.glass = 1;
    target.hue = lerp(0.92, 0.72, (Math.sin((c - 9) * 0.9) + 1) / 2);
    gestureTag.textContent = 'Demo · iki el → vitray';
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

function drawCam() {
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

  for (const lm of hands) {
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
  }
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
    targetsFromHands(hands);
  } else if (mode === 'demo') {
    demoTargets(t);
  }

  approach('warm', 2.5, dt);
  approach('mood', 1.5, dt);
  approach('neon', 2.2, dt);
  approach('glass', 1.3, dt);
  approach('hue', 2.0, dt);
  approach('parallax', 2.0, dt);

  drawCam();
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

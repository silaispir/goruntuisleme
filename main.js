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
  sparks: 0, orb: 0, disco: 0, heart: 0, aimX: 0, aimY: 0, burst: 0,
  colL: 0, colR: 0, hueL: 0.88, hueR: 0.88, blink: 0,
};
const target = { ...state };

let handLandmarker = null;
let mode = 'idle'; // idle | camera | demo
let lastVideoTime = -1;
let hands = [];
let kinds = [];
let heartInfo = null; // two-hand heart on the webcam panel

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

function detectHeart(list) {
  if (list.length !== 2) return null;
  const [a, b] = list;
  const palm = (dist(a[0], a[9]) + dist(b[0], b[9])) / 2;
  const indexTouch = dist(a[8], b[8]) < palm * 0.7;
  const thumbTouch = dist(a[4], b[4]) < palm * 0.7;
  const indexAbove = a[8].y < a[4].y && b[8].y < b[4].y;
  if (!(indexTouch && thumbTouch && indexAbove)) return null;
  const top = { x: (a[8].x + b[8].x) / 2, y: (a[8].y + b[8].y) / 2 };
  const bottom = { x: (a[4].x + b[4].x) / 2, y: (a[4].y + b[4].y) / 2 };
  return { top, bottom };
}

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

  // 🫶 two-hand heart: index tips touch on top, thumb tips touch at the bottom
  heartInfo = detectHeart(list);
  target.heart = heartInfo ? 1 : 0;

  // ✌️ sparks, ☝️ light orb (follows the fingertip), 🤘 disco
  target.sparks = has('V') ? 1 : heartInfo ? 0.15 : 0;
  target.disco = has('rock') ? 1 : 0;
  target.orb = has('point') ? 1 : 0;
  if (heartInfo) {
    target.warm = 0.3;
    target.mood = 1;
    target.neon = 0.2;
    target.glass = 0;
  }
  if (has('point')) {
    const tip = handOf('point')[8];
    target.aimX = clamp((0.5 - tip.x) * 2.2, -1.2, 1.2); // mirrored
    target.aimY = clamp((0.5 - tip.y) * 2.2, -1, 1.2);
  } else {
    target.aimX = 0;
    target.aimY = 0;
  }

  // Each hand drives its own column row: height of the hand = colour level,
  // sideways tilt of the hand = colour. The camera is mirrored, so the hand with the
  // smaller raw x is the user's right hand -> right row of columns.
  target.colL = 0;
  target.colR = 0;
  target.blink = 0;
  list.forEach((lm, i) => {
    const k = kinds[i];
    // thumb–index pinch opening -> glass flicker (other three fingers curled)
    const f = fingers(lm);
    const palm = dist(lm[0], lm[9]) || 1e-3;
    if (!f.middle && !f.ring && !f.pinky) {
      const open = dist(lm[4], lm[8]) / palm;
      target.blink = Math.max(target.blink, clamp((open - 0.15) / 0.6, 0, 1));
    }
    if (heartInfo || !(k === 'open' || k === 'other')) return;
    const side = lm[0].x < 0.5 ? 'R' : 'L';
    const level = clamp((0.95 - lm[0].y) / 0.65, 0.05, 1);
    const angle = Math.atan2(lm[9].x - lm[0].x, lm[0].y - lm[9].y); // 0 = upright
    target['col' + side] = Math.max(target['col' + side], level);
    target['hue' + side] = 0.88 + clamp(angle / (Math.PI / 2), -1, 1) * 0.35;
  });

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
  if (heartInfo) {
    target.hue = 0.95;
  } else if (opens.length >= 2) {
    const spread = Math.abs(opens[0][0].x - opens[1][0].x);
    target.hue = lerp(0.92, 0.7, clamp((spread - 0.25) / 0.45, 0, 1));
  } else {
    target.hue = 0.88;
  }

  // parallax from mean hand x (mirrored)
  target.parallax = list.length ? 0.5 - list.reduce((s, l) => s + l[9].x, 0) / list.length : 0;

  gestureTag.textContent = heartInfo
    ? '🫶 → ENES'
    : hasL
    ? 'L → ışıklar açık'
    : has('rock')
      ? '🤘 → disko modu'
      : has('point')
        ? '☝️ → ışık küresi'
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
const DEMO_LEN = 38;
let demoShockCycle = -1;
function demoTargets(t) {
  const c = t % DEMO_LEN;
  const cycle = Math.floor(t / DEMO_LEN);
  Object.assign(target, { sparks: 0, orb: 0, disco: 0, heart: 0, aimX: 0, aimY: 0, colL: 0, colR: 0, blink: 0 });
  if (c >= 35) {
    // demo of the column hands + pinch flicker
    const u = (c - 35) / 3;
    target.colR = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(u * 6));
    target.colL = 0.2 + 0.8 * (0.5 + 0.5 * Math.sin(u * 6 + 2));
    target.hueR = 0.88 + Math.sin(u * 5) * 0.35;
    target.hueL = 0.88 - Math.sin(u * 5) * 0.35;
    target.blink = u > 0.5 ? 0.8 : 0;
  }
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
    Object.assign(target, { neon: 0.2, orb: 1, aimX: Math.sin(c * 1.1) * 0.9, aimY: Math.sin(c * 2.2) * 0.5 });
    gestureTag.textContent = 'Demo · ☝️ → ışık küresi';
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
  } else if (c < 35) {
    Object.assign(target, { warm: 0.3, mood: 1, neon: 0.3, glass: 0, heart: 1, sparks: 0.15, hue: 0.95 });
    gestureTag.textContent = 'Demo · 🫶 → ENES';
  } else {
    Object.assign(target, { neon: 0, glass: 0, hue: 0.88 });
    gestureTag.textContent = c < 36.5 ? 'Demo · eller → sütun rengi' : 'Demo · parmak aç-kapa → vitray yanıp söner';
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

    // ☝️ glowing orb on the index fingertip with orbiting sparkles
    if (kinds[h] === 'point') {
      const [x, y] = P(lm[8]);
      const R = r * (5 + Math.sin(now / 110));
      ovCtx.save();
      ovCtx.globalCompositeOperation = 'lighter';
      const grd = ovCtx.createRadialGradient(x, y, 0, x, y, R);
      grd.addColorStop(0, 'rgba(255,255,255,0.95)');
      grd.addColorStop(0.3, hsl(hue, 65, 0.7));
      grd.addColorStop(1, hsl(hue, 50, 0));
      ovCtx.fillStyle = grd;
      ovCtx.beginPath();
      ovCtx.arc(x, y, R, 0, Math.PI * 2);
      ovCtx.fill();
      for (let i = 0; i < 6; i++) {
        const a = now / 300 + (i / 6) * Math.PI * 2;
        ovCtx.fillStyle = hsl(hue + 0.05 * i, 70, 0.9);
        ovCtx.beginPath();
        ovCtx.arc(x + Math.cos(a) * R * 1.3, y + Math.sin(a) * R * 1.3, r * 0.6, 0, Math.PI * 2);
        ovCtx.fill();
      }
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

  // 🫶 neon heart between the hands + "ENES"
  if (heartInfo) {
    const [tx, ty] = P(heartInfo.top);
    const [bx, by] = P(heartInfo.bottom);
    const size = Math.max(20, Math.hypot(tx - bx, ty - by));
    const beat = 1 + 0.08 * Math.pow(Math.max(0, Math.sin(now / 1000 * 7)), 12);
    const cx = (tx + bx) / 2;
    const cy = (ty + by) / 2;
    ovCtx.save();
    ovCtx.translate(cx, cy);
    ovCtx.scale(beat, beat);
    ovCtx.globalCompositeOperation = 'lighter';
    ovCtx.shadowColor = '#ff2d7a';
    ovCtx.shadowBlur = r * 6;
    ovCtx.strokeStyle = 'rgba(255, 70, 140, 0.95)';
    ovCtx.fillStyle = 'rgba(255, 40, 120, 0.18)';
    ovCtx.lineWidth = r * 1.1;
    heartPath(ovCtx, size * 0.75);
    ovCtx.fill();
    ovCtx.stroke();
    ovCtx.font = `900 ${Math.round(size * 0.55)}px "Segoe UI", Arial, sans-serif`;
    ovCtx.textAlign = 'center';
    ovCtx.textBaseline = 'bottom';
    ovCtx.shadowColor = '#ff4fd8';
    ovCtx.shadowBlur = r * 8;
    ovCtx.fillStyle = 'rgba(255, 220, 245, 0.95)';
    ovCtx.fillText('ENES', 0, -size * 0.75);
    ovCtx.restore();
  }
}

function heartPath(ctx, s) {
  ctx.beginPath();
  ctx.moveTo(0, s * 0.55);
  ctx.bezierCurveTo(-s * 1.1, -s * 0.1, -s * 0.6, -s * 0.95, 0, -s * 0.45);
  ctx.bezierCurveTo(s * 0.6, -s * 0.95, s * 1.1, -s * 0.1, 0, s * 0.55);
  ctx.closePath();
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
  approach('orb', 4.0, dt);
  approach('heart', 1.1, dt);
  approach('disco', 2.5, dt);
  approach('aimX', 8.0, dt);
  approach('aimY', 8.0, dt);
  approach('colL', 6.0, dt);
  approach('colR', 6.0, dt);
  approach('hueL', 6.0, dt);
  approach('hueR', 6.0, dt);
  approach('blink', 8.0, dt);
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

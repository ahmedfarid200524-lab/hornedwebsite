// Hand control: wave an open hand to scroll. On the hero, make a fist to move
// the figure, or pinch thumb and index finger to rotate it.
// Video is processed in the browser and is never uploaded or saved.
const VERSION = '1.5.0';
const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

const SWIPE_DISTANCE = 0.16; // share of the camera frame height
const SWIPE_WINDOW = 450;    // ms
const COOLDOWN = 800;        // ms between two swipes
const RETURN_LOCK = 1600;    // ms the opposite direction is ignored (the hand coming back)

const ui = document.createElement('div');
ui.id = 'hs';
ui.innerHTML = `
  <div class="hs-ask" role="dialog" aria-labelledby="hs-title">
    <h3 id="hs-title">Scroll with your hand?</h3>
    <p>Enable your camera, then wave up or down to scroll. On the first screen, make a fist to move the figure, or pinch and drag to rotate it. Video stays on your device.</p>
    <p class="hs-error" role="alert"></p>
    <div><button class="hs-yes">Enable camera</button><button class="hs-no">No thanks</button></div>
  </div>
  <div class="hs-live" hidden>
    <video playsinline muted></video>
    <span class="hs-status" aria-live="polite"></span>
    <button class="hs-off">Turn off</button>
  </div>
  <button class="hs-open" hidden>✋ Hand control</button>
  <div class="hs-cursor" hidden></div>`;
document.body.append(ui);

const $ = (s) => ui.querySelector(s);
const ask = $('.hs-ask'), live = $('.hs-live'), open = $('.hs-open');
const video = $('video'), status = $('.hs-status'), errorText = $('.hs-error'), yes = $('.hs-yes');

let landmarker, stream, frame, session = 0;
let points = [], lastSwipe = 0, lastDirection = 0, target = null;

function show(el) { for (const x of [ask, live, open]) x.hidden = x !== el; }

async function loadTracker() {
  if (landmarker) return landmarker;
  const { FilesetResolver, HandLandmarker } = await import(`${CDN}/vision_bundle.mjs`);
  const files = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);
  landmarker = await HandLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: MODEL },
    runningMode: 'VIDEO',
    numHands: 1,
  });
  return landmarker;
}

async function start() {
  const mine = ++session;
  errorText.textContent = '';
  yes.disabled = true;
  yes.textContent = 'Starting…';
  try {
    const media = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: 640, height: 480 }, audio: false,
    });
    if (mine !== session) return media.getTracks().forEach((t) => t.stop());
    stream = media;
    video.srcObject = stream;
    await video.play();
    show(live);
    status.textContent = 'Loading hand tracker…';
    await loadTracker();
    if (mine !== session) return;
    status.textContent = 'Show your hand';
    track();
  } catch (err) {
    if (mine !== session) return;
    stop();
    show(ask);
    errorText.textContent =
      err.name === 'NotAllowedError' ? 'Camera access was blocked. Allow it in your browser settings and try again.'
      : err.name === 'NotFoundError' ? 'No camera was found on this device.'
      : !navigator.mediaDevices ? 'The camera only works over HTTPS or localhost.'
      : 'Could not start hand control. Check your connection and try again.';
  } finally {
    yes.disabled = false;
    yes.textContent = 'Enable camera';
  }
}

function stop() {
  session++;
  cancelAnimationFrame(frame);
  cancelAnimationFrame(gliding);
  target = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  points = [];
  release();
  cursor.hidden = true;
}

let lastTime = -1;
function track() {
  frame = requestAnimationFrame(track);
  if (video.readyState < 2 || video.currentTime === lastTime) return;
  lastTime = video.currentTime;
  const hand = landmarker.detectForVideo(video, performance.now()).landmarks[0];
  onHand(hand, performance.now());
}

// ---- Grab and rotate the figure on the hero ----
const cursor = $('.hs-cursor');
const pose = { x: 0, y: 0, yaw: 0, pitch: 0 };  // where the hand has put it
const shown = { x: 0, y: 0, yaw: 0, pitch: 0 }; // eased towards pose
let grip = null, candidate = null, count = 0, grabFrom = null;
const onHero = () => scrollY < innerHeight * 0.3;
const clamp = (v, max) => Math.max(-max, Math.min(max, v));

function release() { grip = candidate = grabFrom = null; count = 0; }

function readGrip(hand) {
  // Camera frames are 4:3, so scale x before measuring.
  const dist = (a, b) => Math.hypot((hand[a].x - hand[b].x) * 4 / 3, hand[a].y - hand[b].y);
  const palm = dist(0, 9);
  const curled = [[12, 10], [16, 14], [20, 18]].filter(([tip, joint]) => dist(tip, 0) < dist(joint, 0)).length;
  if (curled === 3 && dist(8, 0) < dist(6, 0) * 1.1) return 'move';
  if (curled <= 1 && dist(4, 8) < palm * 0.35) return 'rotate';
  return null;
}

// Returns true while the hand is busy with the figure, so it does not scroll.
function handleGrab(hand, now) {
  const seen = onHero() ? readGrip(hand) : null;
  if (seen === candidate) count++; else { candidate = seen; count = 1; }
  // Need a few steady frames, so one bad frame neither grabs nor drops.
  if (seen !== grip && count >= (grip ? 5 : 3)) {
    grip = seen;
    grabFrom = null;
    if (!grip) lastSwipe = now; // opening the hand must not scroll
  }
  const at = { x: 1 - hand[9].x, y: hand[9].y }; // mirrored, like the preview
  cursor.hidden = !onHero();
  cursor.style.left = `${clamp((at.x - 0.5) * 1.6, 0.5) * 100 + 50}%`;
  cursor.style.top = `${clamp((at.y - 0.5) * 1.6, 0.5) * 100 + 50}%`;
  cursor.dataset.grip = grip || '';
  if (!grip) return seen !== null;
  grabFrom ??= { ...at, pose: { ...pose } };
  const dx = at.x - grabFrom.x, dy = at.y - grabFrom.y;
  if (seen !== grip) return true;
  if (grip === 'move') {
    pose.x = clamp(grabFrom.pose.x + dx * 1.6, 0.42);
    pose.y = clamp(grabFrom.pose.y + dy * 1.6, 0.35);
    status.textContent = 'Moving';
  } else {
    pose.yaw = grabFrom.pose.yaw + dx * Math.PI * 3;
    pose.pitch = grabFrom.pose.pitch + dy * Math.PI * 2;
    status.textContent = 'Rotating';
  }
  return true;
}

// Called by the 3D scene just before it draws each frame.
let home = null;
window.__figure = (model, camera, view) => {
  home ??= {
    position: model.position.clone(),
    quaternion: model.quaternion.clone(),
    centre: window.__dbg.full.getCenter(model.position.clone()),
  };
  // Scrolling away puts the figure back, so the other shots stay framed.
  if (!onHero()) {
    pose.x = pose.y = 0;
    pose.yaw = Math.round(shown.yaw / (2 * Math.PI)) * 2 * Math.PI;
    pose.pitch = Math.round(shown.pitch / (2 * Math.PI)) * 2 * Math.PI;
    if (grip) release();
  }
  for (const k in shown) shown[k] += (pose[k] - shown[k]) * 0.18;

  camera.updateMatrixWorld();
  const right = home.position.clone().setFromMatrixColumn(camera.matrixWorld, 0);
  const up = home.position.clone().setFromMatrixColumn(camera.matrixWorld, 1);
  const turn = home.quaternion.clone().setFromAxisAngle(home.position.clone().set(0, 1, 0), shown.yaw);
  const tilt = home.quaternion.clone().setFromAxisAngle(right, shown.pitch).multiply(turn);
  const height = 2 * camera.position.distanceTo(home.centre.clone().set(view.tx, view.ty, view.tz))
    * Math.tan(camera.fov * Math.PI / 360);
  home.centre.copy(window.__dbg.full.getCenter(home.centre));
  model.quaternion.copy(tilt).multiply(home.quaternion);
  model.position.copy(home.position).sub(home.centre).applyQuaternion(tilt).add(home.centre)
    .addScaledVector(right, shown.x * height * camera.aspect)
    .addScaledVector(up, -shown.y * height);
};

function onHand(hand, now) {
  if (!hand) { points = []; release(); cursor.hidden = true; status.textContent = 'Show your hand'; return; }
  if (handleGrab(hand, now)) { points = []; return; }
  if (now - lastSwipe < COOLDOWN) { points = []; return; }
  status.textContent = onHero() ? 'Wave, fist or pinch' : 'Wave up or down';
  const { x, y } = hand[9]; // middle of the palm
  points.push({ x, y, t: now });
  points = points.filter((p) => now - p.t <= SWIPE_WINDOW);
  const dx = x - points[0].x, dy = y - points[0].y;
  if (Math.abs(dy) < SWIPE_DISTANCE || Math.abs(dy) < Math.abs(dx) * 1.3) return;
  const direction = dy < 0 ? 1 : -1; // hand up = next part, like swiping a phone
  if (direction !== lastDirection && now - lastSwipe < RETURN_LOCK) return;
  lastSwipe = now;
  lastDirection = direction;
  points = [];
  go(direction);
}

function go(direction) {
  const panels = [...document.querySelectorAll('.panel')];
  const tops = panels.map((p) => p.getBoundingClientRect().top + scrollY);
  const from = target ?? scrollY;
  const next = direction > 0
    ? tops.find((t) => t > from + 40)
    : [...tops].reverse().find((t) => t < from - 40);
  if (next === undefined) return;
  target = next;
  status.textContent = direction > 0 ? '↑ Next' : '↓ Back';
  glide(next);
}

// Move one frame at a time so a real wheel or touch can interrupt at once.
let gliding;
function glide(to) {
  cancelAnimationFrame(gliding);
  const from = scrollY, begin = performance.now();
  const step = (now) => {
    const k = Math.min(1, Math.max(0, (now - begin) / 900));
    window.scrollTo({ top: from + (to - from) * (1 - (1 - k) ** 3), behavior: 'instant' });
    if (k < 1) gliding = requestAnimationFrame(step);
    else target = null;
  };
  gliding = requestAnimationFrame(step);
}

// A real wheel or touch takes over from a hand scroll.
for (const type of ['wheel', 'touchstart']) {
  addEventListener(type, () => { cancelAnimationFrame(gliding); target = null; }, { passive: true });
}

yes.onclick = start;
$('.hs-no').onclick = () => { stop(); show(open); };
$('.hs-off').onclick = () => { stop(); show(open); };
open.onclick = () => show(ask);

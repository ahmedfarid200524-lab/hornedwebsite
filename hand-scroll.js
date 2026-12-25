// Scroll the story by waving a hand up or down in front of the camera.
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
    <p>Enable your camera, then wave up for the next part or down to go back. Video stays on your device.</p>
    <p class="hs-error" role="alert"></p>
    <div><button class="hs-yes">Enable camera</button><button class="hs-no">No thanks</button></div>
  </div>
  <div class="hs-live" hidden>
    <video playsinline muted></video>
    <span class="hs-status" aria-live="polite"></span>
    <button class="hs-off">Turn off</button>
  </div>
  <button class="hs-open" hidden>✋ Hand control</button>`;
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
}

let lastTime = -1;
function track() {
  frame = requestAnimationFrame(track);
  if (video.readyState < 2 || video.currentTime === lastTime) return;
  lastTime = video.currentTime;
  const hand = landmarker.detectForVideo(video, performance.now()).landmarks[0];
  onHand(hand, performance.now());
}

function onHand(hand, now) {
  if (!hand) { points = []; status.textContent = 'Show your hand'; return; }
  if (now - lastSwipe < COOLDOWN) { points = []; return; }
  status.textContent = 'Wave up or down';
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

/* =========================================================================
   Finger Runner — a finger-controlled endless runner.
   - 3-lane road; player car avoids oncoming vehicles (car/bus/ambulance/truck).
   - Webcam + MediaPipe Hand Landmarker controls the lane via the index finger.
   - Show your OPEN WHOLE HAND to pause / resume.
   - Keyboard fallback (arrows / A D / Space) always works.
   ========================================================================= */

/* ----------------------------- DOM elements ----------------------------- */
const canvas = document.getElementById("gameCanvas");
const ctx = canvas.getContext("2d");

const startScreen = document.getElementById("startScreen");
const gameOverScreen = document.getElementById("gameOverScreen");
const pauseScreen = document.getElementById("pauseScreen");

const startBtn = document.getElementById("startBtn");
const restartBtn = document.getElementById("restartBtn");
const restartBtn2 = document.getElementById("restartBtn2");
const pauseBtn = document.getElementById("pauseBtn");

const scoreEl = document.getElementById("score");
const bestEl = document.getElementById("best");
const speedEl = document.getElementById("speed");
const laneInfoEl = document.getElementById("laneInfo");

const handStatusEl = document.getElementById("handStatus");
const laneStatusEl = document.getElementById("laneStatus");

const video = document.getElementById("webcam");
const overlayCanvas = document.getElementById("overlayCanvas");
const overlayCtx = overlayCanvas.getContext("2d");

/* ----------------------------- Game constants ----------------------------- */
const LANE_COUNT = 3;
const LANE_NAMES = ["LEFT", "CENTER", "RIGHT"];
// How far (0..1) the fingertip must move from the hand's resting position to
// switch lanes. Relative mapping so left/right are equally easy regardless of
// where the hand sits in the camera frame.
const LANE_REL_THRESH = 0.13;

const ROAD_MARGIN = 50;
const LANE_WIDTH = (canvas.width - ROAD_MARGIN * 2) / LANE_COUNT;
const PLAYER_Y = canvas.height - 120;

// Vehicle types: name + size + color, drawn as little cars/buses/etc.
const VEHICLE_TYPES = [
  { name: "car",       width: 46, height: 78, color: "#f72585" },
  { name: "bus",       width: 50, height: 104, color: "#ffd166" },
  { name: "ambulance", width: 50, height: 92, color: "#f1f1f1" },
  { name: "truck",     width: 54, height: 110, color: "#4361ee" },
];

/* ----------------------------- Game state ----------------------------- */
const game = {
  state: "start",   // "start" | "playing" | "paused" | "over"
  score: 0,
  best: Number(localStorage.getItem("fingerRunnerBest") || 0),
  speed: 1,
  obstacles: [],
  spawnTimer: 0,
  scroll: 0,        // drives road/side scrolling animation
  lastTime: 0,
  rafId: null,      // guarantees a single game loop
};

// Player car: `lane` is target lane (0,1,2); `x` is the smoothly animated position.
const player = { lane: 1, x: laneCenterX(1), width: 46, height: 80 };

/* ----------------------------- Lane helpers ----------------------------- */
function laneCenterX(laneIndex) {
  return ROAD_MARGIN + LANE_WIDTH * laneIndex + LANE_WIDTH / 2;
}

// Convert a normalized finger X (0..1) into a lane.
// Uses a RELATIVE mapping: the lane depends on how far the fingertip is from
// the hand's resting position (handCenterX), which self-calibrates while the
// hand is centered. This makes LEFT and RIGHT equally easy and adapts to where
// the hand sits in the camera frame. A small debounce stops jitter flicker.
let lastRawLane = 1;
let laneStableCount = 0;
let handCenterX = 0.5; // smoothed resting position of the fingertip
function fingerXToLane(nx) {
  const rel = nx - handCenterX;
  let target;
  if (rel < -LANE_REL_THRESH) target = 0;       // LEFT
  else if (rel > LANE_REL_THRESH) target = 2;    // RIGHT
  else {
    target = 1;                                  // CENTER
    // Only re-learn the resting position while centered, so holding a left or
    // right lane does not slowly drift the center back and flip the car.
    handCenterX += (nx - handCenterX) * 0.05;
  }

  if (target === lastRawLane) laneStableCount++;
  else { laneStableCount = 0; lastRawLane = target; }
  // Low debounce (2 frames) so quick flicks/shakes register, while single-frame
  // noise is still ignored.
  return laneStableCount >= 2 ? target : player.lane;
}

/* ----------------------------- Input (keyboard) ----------------------------- */
document.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") moveLeft();
  else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D") moveRight();
  else if (e.key === " ") { e.preventDefault(); togglePause(); }
});

function moveLeft()  { if (game.state === "playing") player.lane = Math.max(0, player.lane - 1); }
function moveRight() { if (game.state === "playing") player.lane = Math.min(LANE_COUNT - 1, player.lane + 1); }

/* ----------------------------- Obstacles ----------------------------- */
function spawnObstacle() {
  const typeIndex = Math.floor(Math.random() * VEHICLE_TYPES.length);
  const t = VEHICLE_TYPES[typeIndex];
  const lane = Math.floor(Math.random() * LANE_COUNT);
  game.obstacles.push({
    lane, x: laneCenterX(lane), y: -t.height,
    width: t.width, height: t.height, type: typeIndex,
  });
}

/* ----------------------------- Collision ----------------------------- */
function rectsOverlap(ax, ay, aw, ah, bx, by, bw, bh) {
  return (
    ax - aw / 2 < bx + bw / 2 && ax + aw / 2 > bx - bw / 2 &&
    ay - ah / 2 < by + bh / 2 && ay + ah / 2 > by - bh / 2
  );
}
function checkCollisions() {
  for (const obs of game.obstacles) {
    if (rectsOverlap(player.x, PLAYER_Y, player.width, player.height,
                     obs.x, obs.y, obs.width, obs.height)) {
      endGame(); return;
    }
  }
}

/* ----------------------------- Game loop ----------------------------- */
function loop(timestamp) {
  const dt = (timestamp - game.lastTime) / 1000 || 0;
  game.lastTime = timestamp;
  if (game.state === "playing") update(dt);
  render();
  game.rafId = requestAnimationFrame(loop);
}

function update(dt) {
  // Smoothly slide the car toward its target lane (no teleport); faster
  // factor keeps it responsive even at high game speed.
  player.x += (laneCenterX(player.lane) - player.x) * Math.min(1, dt * 16);

  // Difficulty ramps with score; survival builds score.
  game.speed = 1 + game.score / 400;
  game.score += dt * 12 * game.speed;
  game.scroll += dt * 240 * game.speed;

  // Spawn faster as speed grows, but keep it always passable.
  game.spawnTimer -= dt;
  const spawnInterval = Math.max(0.5, 1.2 - game.speed * 0.07);
  if (game.spawnTimer <= 0) { spawnObstacle(); game.spawnTimer = spawnInterval; }

  const fallSpeed = 360 * game.speed; // increased base speed
  for (const obs of game.obstacles) obs.y += fallSpeed * dt;
  game.obstacles = game.obstacles.filter((o) => o.y < canvas.height + 130);

  checkCollisions();

  scoreEl.textContent = Math.floor(game.score);
  bestEl.textContent = Math.floor(game.best);
  speedEl.textContent = game.speed.toFixed(1) + "x";
  laneInfoEl.textContent = LANE_NAMES[player.lane];
}

/* ----------------------------- Rendering ----------------------------- */
function render() {
  drawBackground();
  drawRoad();
  for (const obs of game.obstacles) drawVehicle(obs);
  drawPlayer();
}

function drawBackground() {
  // Dusk purple-pink gradient background.
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0, "#355C7D");
  g.addColorStop(0.5, "#6C5B7B");
  g.addColorStop(1, "#C06C84");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Scrolling side "buildings" with little lit windows for a sense of speed.
  const block = 70;
  const off = game.scroll % block;
  for (let side = 0; side < 2; side++) {
    const baseX = side === 0 ? 0 : canvas.width - ROAD_MARGIN + 10;
    for (let i = -1; i < canvas.height / block + 1; i++) {
      const y = i * block + off;
      const w = ROAD_MARGIN - 14;
      const h = block - 14;
      ctx.fillStyle = "rgba(20,20,40,0.35)";
      ctx.fillRect(baseX + (side === 0 ? 6 : 0), y, w, h);
      // a couple of glowing windows
      ctx.fillStyle = "rgba(255,221,148,0.45)";
      ctx.fillRect(baseX + (side === 0 ? 12 : 6), y + 10, 6, 6);
      ctx.fillRect(baseX + (side === 0 ? 26 : 20), y + 30, 6, 6);
    }
  }
}

function drawRoad() {
  // Road surface with subtle gradient.
  const rg = ctx.createLinearGradient(ROAD_MARGIN, 0, canvas.width - ROAD_MARGIN, 0);
  rg.addColorStop(0, "#2b2f4a");
  rg.addColorStop(0.5, "#343a5c");
  rg.addColorStop(1, "#2b2f4a");
  ctx.fillStyle = rg;
  ctx.fillRect(ROAD_MARGIN, 0, LANE_WIDTH * LANE_COUNT, canvas.height);

  // Bright side edges.
  ctx.fillStyle = "#4cc9f0";
  ctx.fillRect(ROAD_MARGIN - 4, 0, 4, canvas.height);
  ctx.fillRect(canvas.width - ROAD_MARGIN, 0, 4, canvas.height);

  // Moving dashed lane separators.
  ctx.strokeStyle = "rgba(255,255,255,0.7)";
  ctx.lineWidth = 5;
  ctx.setLineDash([26, 28]);
  ctx.lineDashOffset = -(game.scroll % 54);
  for (let i = 1; i < LANE_COUNT; i++) {
    const x = ROAD_MARGIN + LANE_WIDTH * i;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke();
  }
  ctx.setLineDash([]);
}

// Draw a vehicle obstacle based on its type.
function drawVehicle(obs) {
  const t = VEHICLE_TYPES[obs.type];
  const x = obs.x, y = obs.y;
  const left = x - t.width / 2, top = y - t.height / 2;

  // Body
  ctx.fillStyle = t.color;
  roundRect(left, top, t.width, t.height, 10); ctx.fill();

  // Windshield / windows
  ctx.fillStyle = "rgba(10,14,30,0.85)";
  if (t.name === "bus" || t.name === "truck") {
    for (let i = 0; i < 3; i++) {
      roundRect(left + 6, top + 12 + i * 26, t.width - 12, 18, 4); ctx.fill();
    }
  } else {
    roundRect(left + 8, top + 14, t.width - 16, 22, 5); ctx.fill();
    roundRect(left + 8, top + t.height - 34, t.width - 16, 18, 5); ctx.fill();
  }

  // Headlights (front faces the player)
  ctx.fillStyle = "#fff6c2";
  ctx.fillRect(left + 5, top + t.height - 8, 8, 5);
  ctx.fillRect(left + t.width - 13, top + t.height - 8, 8, 5);

  // Ambulance red cross
  if (t.name === "ambulance") {
    ctx.fillStyle = "#e5383b";
    const cx = x, cy = y, s = 9;
    ctx.fillRect(cx - s / 2, cy - 3, s, 6);
    ctx.fillRect(cx - 3, cy - s / 2, 6, s);
  }

  // Wheels
  ctx.fillStyle = "#111";
  ctx.fillRect(left - 4, top + 14, 5, 18);
  ctx.fillRect(left + t.width - 1, top + 14, 5, 18);
  ctx.fillRect(left - 4, top + t.height - 32, 5, 18);
  ctx.fillRect(left + t.width - 1, top + t.height - 32, 5, 18);
}

function drawPlayer() {
  const x = player.x, y = PLAYER_Y;
  const w = player.width, h = player.height;
  const left = x - w / 2, top = y - h / 2;

  // Glow
  ctx.save();
  ctx.shadowColor = "#4cc9f0"; ctx.shadowBlur = 18;

  // Body
  ctx.fillStyle = "#4cc9f0";
  roundRect(left, top, w, h, 12); ctx.fill();
  ctx.restore();

  // Cockpit
  ctx.fillStyle = "#0c0e1c";
  roundRect(left + 8, top + 12, w - 16, 24, 6); ctx.fill();
  // Rear spoiler
  ctx.fillStyle = "#3a86ff";
  ctx.fillRect(left - 4, top + h - 14, w + 8, 8);
  // Wheels
  ctx.fillStyle = "#111";
  ctx.fillRect(left - 5, top + 12, 6, 22);
  ctx.fillRect(left + w - 1, top + 12, 6, 22);
  ctx.fillRect(left - 5, top + h - 34, 6, 22);
  ctx.fillRect(left + w - 1, top + h - 34, 6, 22);
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* ----------------------------- State transitions ----------------------------- */
function startGame() {
  // First Start click also boots the webcam (user gesture = reliable permission).
  initHandTracking();

  if (game.rafId) cancelAnimationFrame(game.rafId);
  game.state = "playing";
  game.score = 0; game.speed = 1; game.obstacles = []; game.spawnTimer = 0;
  player.lane = 1; player.x = laneCenterX(1);
  handCenterX = 0.5; lastRawLane = 1; laneStableCount = 0;
  pauseLatched = false; pauseStableCount = 0;
  restartLatched = false; restartStableCount = 0;

  startScreen.classList.add("hidden");
  gameOverScreen.classList.add("hidden");
  pauseScreen.classList.add("hidden");

  game.lastTime = performance.now();
  game.rafId = requestAnimationFrame(loop);
}

function endGame() {
  game.state = "over";
  if (game.score > game.best) {
    game.best = game.score;
    localStorage.setItem("fingerRunnerBest", String(Math.floor(game.best)));
  }
  document.getElementById("finalScore").textContent = Math.floor(game.score);
  document.getElementById("bestScore").textContent = Math.floor(game.best);
  gameOverScreen.classList.remove("hidden");
}

function togglePause() {
  if (game.state === "playing") {
    game.state = "paused";
    pauseScreen.classList.remove("hidden");
    pauseBtn.textContent = "Resume";
  } else if (game.state === "paused") {
    game.state = "playing";
    pauseScreen.classList.add("hidden");
    pauseBtn.textContent = "Pause";
    game.lastTime = performance.now();
  }
}

/* ----------------------------- Buttons ----------------------------- */
startBtn.addEventListener("click", startGame);
restartBtn.addEventListener("click", startGame);
restartBtn2.addEventListener("click", startGame);
pauseBtn.addEventListener("click", togglePause);

/* =========================================================================
   Webcam + MediaPipe Hand Landmarker
   ========================================================================= */
const WASM_URLS = [
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.8/wasm",
  "https://unpkg.com/@mediapipe/tasks-vision@0.10.8/wasm",
];
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

let handLandmarker = null;
let webcamReady = false;
let handTrackingStarted = false;
let pauseLatched = false;    // so one open-hand toggles pause once, not every frame
let pauseStableCount = 0;    // frames the hand has been steadily open (anti-jitter)
let restartLatched = false;  // so the both-hands gesture restarts once, not every frame
let restartStableCount = 0;  // frames both hands have been steadily visible

async function initHandTracking() {
  if (handTrackingStarted) return; // boot webcam/model only once
  handTrackingStarted = true;

  // 1) Start the webcam FIRST so the camera is always accessed even if the
  //    model later fails to download.
  try {
    await startWebcam();
  } catch (err) {
    console.warn("Webcam error:", err);
    setHandStatus("camera", err.name + ": " + err.message);
    return; // without a camera there is no hand control; keyboard still works
  }

  // 2) Load the Hand Landmarker model (GPU, falling back to CPU).
  try {
    if (typeof HandLandmarker === "undefined") throw new Error("MediaPipe bundle not loaded (CDN blocked?)");
    // Try each WASM host until one loads (jsdelivr, then unpkg).
    let vision;
    for (const url of WASM_URLS) {
      try { vision = await FilesetResolver.forVisionTasks(url); break; }
      catch (wasmErr) { console.warn("WASM host failed:", url, wasmErr); }
    }
    if (!vision) throw new Error("Could not load MediaPipe WASM from any CDN");
    try {
      handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
        runningMode: "VIDEO", numHands: 2,
      });
    } catch (gpuErr) {
      console.warn("GPU delegate failed, using CPU:", gpuErr);
      handLandmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "CPU" },
        runningMode: "VIDEO", numHands: 2,
      });
    }
    console.log("Hand Landmarker ready");
    detectHands();
  } catch (err) {
    console.warn("Hand model failed to load:", err);
    setHandStatus("model", "model failed: " + err.message);
    drawWebcamOnly(); // still show the camera feed
  }
}

async function startWebcam() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: 320, height: 240 }, audio: false,
  });
  video.srcObject = stream;
  await video.play();
  webcamReady = true;
}

// Count how many of the four fingers are extended (tip farther from wrist than MCP).
function countExtendedFingers(lm) {
  const wrist = lm[0];
  const fingers = [
    { tip: 8,  mcp: 5 },   // index
    { tip: 12, mcp: 9 },   // middle
    { tip: 16, mcp: 13 },  // ring
    { tip: 20, mcp: 17 },  // pinky
  ];
  let count = 0;
  for (const f of fingers) {
    const dTip = dist(lm[f.tip], wrist);
    const dMcp = dist(lm[f.mcp], wrist);
    if (dTip > dMcp * 1.05) count++;
  }
  return count;
}
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

function detectHands() {
  if (!handLandmarker || !webcamReady) return;
  if (video.readyState >= 2) {
    let results;
    try {
      results = handLandmarker.detectForVideo(video, performance.now());
    } catch (e) {
      // Show the real error once instead of failing silently every frame.
      console.warn("detectForVideo error:", e);
      setHandStatus("model", "detect error: " + e.message);
      requestAnimationFrame(detectHands);
      return;
    }

    drawOverlay(results);

    const hands = results.landmarks || [];

    if (hands.length >= 2) {
      // BOTH HANDS (Illuminati / triangle) -> RESTART.
      // Only fires on the game-over / paused screens so it can't accidentally
      // restart a run you're still playing.
      restartStableCount++;
      if (restartStableCount >= 4 && !restartLatched) {
        restartLatched = true;
        if (game.state === "over" || game.state === "paused") startGame();
        setHandStatus("detected", "BOTH HANDS (restart)");
      }
      // While the restart gesture is shown, ignore steering/pause.
    } else {
      restartStableCount = 0;
      restartLatched = false;

      if (hands.length > 0) {
        const lm = hands[0];
        const extended = countExtendedFingers(lm);

        if (extended >= 4) {
          // WHOLE HAND OPEN (all 4 fingers up) -> pause / resume.
          // Steady for a few frames so a momentary jitter can't pause.
          pauseStableCount++;
          if (pauseStableCount >= 4 && !pauseLatched) {
            pauseLatched = true;
            togglePause();
            setHandStatus("detected", "OPEN HAND (pause)");
          }
        } else {
          pauseStableCount = 0;
          pauseLatched = false; // reset so the next open hand can trigger again
          // Otherwise steer using only the INDEX FINGERTIP X (mirrored so the
          // finger moving right on screen moves the car right).
          const nx = 1 - lm[8].x;
          const lane = fingerXToLane(nx);
          if (game.state === "playing") player.lane = lane;
          setHandStatus("detected", "Lane: " + LANE_NAMES[lane]);
        }
      } else {
        pauseStableCount = 0;
        pauseLatched = false;
        setHandStatus("nohand");
      }
    }
  }
  requestAnimationFrame(detectHands);
}

// Fallback: just mirror the camera if the model failed to load.
function drawWebcamOnly() {
  if (!webcamReady) return;
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  drawMirroredVideo();
  requestAnimationFrame(drawWebcamOnly);
}

// Draw the webcam feed flipped horizontally so it feels like a mirror (selfie).
function drawMirroredVideo() {
  overlayCtx.save();
  overlayCtx.translate(overlayCanvas.width, 0);
  overlayCtx.scale(-1, 1);
  overlayCtx.drawImage(video, 0, 0, overlayCanvas.width, overlayCanvas.height);
  overlayCtx.restore();
}

function drawOverlay(results) {
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);
  drawMirroredVideo();

  if (!results.landmarks) return;
  // Draw landmarks inside the same mirrored transform so the dots line up
  // with the mirrored video feed. Draws every detected hand.
  overlayCtx.save();
  overlayCtx.translate(overlayCanvas.width, 0);
  overlayCtx.scale(-1, 1);
  for (const lm of results.landmarks) {
    overlayCtx.fillStyle = "rgba(255,255,255,0.6)";
    for (const p of lm) {
      overlayCtx.beginPath();
      overlayCtx.arc(p.x * overlayCanvas.width, p.y * overlayCanvas.height, 3, 0, Math.PI * 2);
      overlayCtx.fill();
    }
    // Highlight the index fingertip (landmark 8) used for steering.
    const tip = lm[8];
    overlayCtx.fillStyle = "#51ff8f";
    overlayCtx.beginPath();
    overlayCtx.arc(tip.x * overlayCanvas.width, tip.y * overlayCanvas.height, 7, 0, Math.PI * 2);
    overlayCtx.fill();
  }
  overlayCtx.restore();
}

// state: "detected" | "nohand" | "camera" | "model"
function setHandStatus(state, detail) {
  const map = {
    detected: ["HAND DETECTED", "status hand"],
    nohand:   ["NO HAND DETECTED", "status no-hand"],
    camera:   ["CAMERA DENIED", "status no-hand"],
    model:    ["HAND TRACKING OFF", "status no-hand"],
  };
  const [txt, cls] = map[state] || map.nohand;
  handStatusEl.textContent = txt;
  handStatusEl.className = cls;
  laneStatusEl.textContent = detail ? detail : "Lane: —";
}

bestEl.textContent = Math.floor(game.best);

// --- Cached DOM References ---
const dom = {
    canvas: document.getElementById("pongCanvas"),
    score: document.getElementById("score"),
    hitCount: document.getElementById("hit_count"),
    ballSpeed: document.getElementById("ball_speed"),
    playContainer: document.getElementById("playButtonContainer"),
    play1P: document.getElementById("playButton1P"),
    play2P: document.getElementById("playButton2P"),
    gameControls: document.getElementById("gameControls"),
    pauseBtn: document.getElementById("pauseButton"),
    resetBtn: document.getElementById("resetButton"),
    soundBtn: document.getElementById("soundButton"),
    padelToggle: document.getElementById("padelToggle"),
    gameTitleName: document.getElementById("gameTitleName"),
    instructions: document.getElementById("controlInstructions")
};
const canvas = dom.canvas;
const ctx = canvas.getContext("2d");

// --- Core Game State ---
let leftScore = 0;
let rightScore = 0;

let initialBallSpeed = 0;
let computedBallSpeed = 0;
let maxBallSpeed = 0;

let paddleWidth = 0;
let paddleHeight = 0;
let paddleSpeed = 0;

let leftPaddleY = 0;
let rightPaddleY = 0;
let leftPaddleVelocity = 0;
let rightPaddleVelocity = 0;

// Touch / mouse control targets (null means no active drag)
let leftPaddleTargetY = null;
let rightPaddleTargetY = null;

// Held keyboard states for crisp reversals & shot modifiers
const keys = {
    leftUp: false,
    leftDown: false,
    rightUp: false,
    rightDown: false,
    shift: false,
    boastB: false,
    sliceC: false
};
let boastArmedUntil = 0;
let sliceArmedUntil = 0;

const ball = { x: 0, y: 0, radius: 0, velocityX: 0, velocityY: 0 };

let numHits = 0;
let hasInitializedDimensions = false;

const FIXED_STEP_MS = 1000 / 60;
let rafId = null;
let lastFrameTime = 0;
let physicsAccumulator = 0;
let isGameRunning = false;
let isPaused = false;
let isAiActive = false;

// --- Cached Theme Colors ---
const DARK_COLORS = { fg: "#EEE", bg: "#262626" };
const LIGHT_COLORS = { fg: "#262626", bg: "#f0f0f0" };
let courtColors = DARK_COLORS;

function refreshCourtColors() {
    courtColors = document.documentElement.getAttribute("data-theme") === "light"
        ? LIGHT_COLORS
        : DARK_COLORS;
}
refreshCourtColors();

// --- Ad-hoc Isometric 3D Padel Mode (lazy-loaded on click or typing "padel") ---
const PADEL_MODULE_URL = "./padel.js?v=5";
let padelDesired = false;
let padelRenderer = null;
let padelModulePromise = null;
let easterEggBuffer = "";

function isPadelActive() {
    return Boolean(padelRenderer && padelRenderer.isActive());
}

function isPadelRulesEnabled() {
    return Boolean(padelDesired && padelRenderer);
}

function isBoastArmed() {
    return keys.shift || keys.boastB || performance.now() <= boastArmedUntil;
}

function isSliceArmed() {
    return keys.sliceC || performance.now() <= sliceArmedUntil;
}

// Reusable state objects to avoid per-tick / per-frame heap allocations
const padelState = {
    width: 0,
    height: 0,
    paddleWidth: 0,
    paddleHeight: 0,
    paddleSpeed: 0,
    computedBallSpeed: 0,
    maxBallSpeed: 0,
    leftPaddleY: 0,
    rightPaddleY: 0,
    leftPaddleVelocity: 0,
    rightPaddleVelocity: 0,
    ball,
    isAiActive: false,
    setLeftPaddleY(y) { leftPaddleY = y; },
    setRightPaddleY(y) { rightPaddleY = y; },
    onServeLaunched() {
        numHits = 0;
        updateHitCount();
        updateBallSpeed();
        playSfx("paddle");
        updateControlInstructions();
    }
};

function syncPadelState() {
    padelState.width = canvas.width;
    padelState.height = canvas.height;
    padelState.paddleWidth = paddleWidth;
    padelState.paddleHeight = paddleHeight;
    padelState.paddleSpeed = paddleSpeed;
    padelState.computedBallSpeed = computedBallSpeed;
    padelState.maxBallSpeed = maxBallSpeed;
    padelState.leftPaddleY = leftPaddleY;
    padelState.rightPaddleY = rightPaddleY;
    padelState.leftPaddleVelocity = leftPaddleVelocity;
    padelState.rightPaddleVelocity = rightPaddleVelocity;
    padelState.isAiActive = isAiActive;
    return padelState;
}

const renderState = {
    width: 0,
    height: 0,
    paddleWidth: 0,
    paddleHeight: 0,
    leftPaddleY: 0,
    rightPaddleY: 0,
    ball,
    colors: DARK_COLORS,
    isGameRunning: false,
    isPaused: false,
    isAiActive: false,
    boastArmed: false,
    sliceArmed: false
};

function tryLaunchPadelServe() {
    if (!isGameRunning || isPaused || !isPadelRulesEnabled()) return false;
    if (!padelRenderer.isHumanServing(isAiActive)) return false;
    const state = syncPadelState();
    if (padelRenderer.launchServe(state)) {
        state.onServeLaunched();
        return true;
    }
    return false;
}

function handleServeFaultRetry() {
    playSfx("score");
    numHits = 0;
    updateHitCount();
    padelRenderer.prepareServe(syncPadelState(), true);
    updateControlInstructions();
    dom.ballSpeed.innerText = "serve";
}

function updatePadelButton(loading = false) {
    if (dom.gameTitleName) {
        dom.gameTitleName.textContent = padelDesired ? "padel" : "pong";
    }
    if (dom.canvas) {
        dom.canvas.setAttribute(
            "aria-label",
            padelDesired ? "Interactive 3D Padel game canvas" : "Interactive Pong game canvas"
        );
    }
    const btn = dom.padelToggle;
    if (!btn) return;
    btn.setAttribute("aria-pressed", String(padelDesired));
    btn.setAttribute(
        "aria-label",
        padelDesired ? "Switch back to 2D Pong mode" : "Switch to 3D Padel mode"
    );
    btn.classList.toggle("is-loading", loading);
}

async function togglePadelMode() {
    padelDesired = !padelDesired;
    updatePadelButton(false);

    if (!padelRenderer) {
        if (!padelDesired) return;
        updatePadelButton(true);
        try {
            padelModulePromise = padelModulePromise || import(PADEL_MODULE_URL);
            const mod = await padelModulePromise;
            if (!padelRenderer) {
                padelRenderer = mod.createPadelRenderer();
            }
        } catch (err) {
            padelDesired = false;
            padelModulePromise = null;
            updatePadelButton(false);
            console.error("Failed to load Padel 3D module:", err);
            return;
        }
        updatePadelButton(false);
    }

    padelRenderer.setEnabled(padelDesired);
    if (padelDesired) {
        if (isGameRunning) {
            padelRenderer.syncMidRally(ball, canvas.width, canvas.height);
        } else {
            padelRenderer.resetMatch(null);
        }
    } else if (isGameRunning && ball.velocityX === 0 && ball.velocityY === 0) {
        serveBall();
        updateBallSpeed();
    }
    updateScoreDisplay();
    updateControlInstructions();
    ensureRenderLoop();
}

// --- 8-bit Web Audio SFX ---
const SFX_STORAGE_KEY = "pong_muted";
const SFX_PRESETS = {
    paddle: { freq: 459, duration: 0.045 },
    slice: { freq: 620, duration: 0.035 },
    wall: { freq: 226, duration: 0.04 },
    turf: { freq: 185, duration: 0.025 },
    score: { freq: 145, duration: 0.14 }
};
let isMuted = localStorage.getItem(SFX_STORAGE_KEY) === "true";
let audioCtx = null;

function initAudio() {
    if (isMuted) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!audioCtx) {
        audioCtx = new AudioContextClass();
    }
    if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
    }
}

function playSfx(type) {
    if (isMuted || !audioCtx) return;
    const preset = SFX_PRESETS[type];
    if (!preset) return;

    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(preset.freq, now);
    gain.gain.setValueAtTime(0.06, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + preset.duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + preset.duration);
}

function updateSoundButton() {
    if (!dom.soundBtn) return;
    dom.soundBtn.textContent = isMuted ? "SFX: Off" : "SFX: On";
    dom.soundBtn.setAttribute(
        "aria-label",
        isMuted ? "Unmute sound effects" : "Mute sound effects"
    );
}

function toggleMute() {
    isMuted = !isMuted;
    localStorage.setItem(SFX_STORAGE_KEY, String(isMuted));
    if (!isMuted) initAudio();
    updateSoundButton();
}

// --- Responsive Court Scaling ---
function applyCanvasDimensions(width, height) {
    const prevWidth = canvas.width;
    const prevHeight = canvas.height;

    canvas.width = width;
    canvas.height = height;

    initialBallSpeed = width / 200;
    computedBallSpeed = Math.hypot(initialBallSpeed, initialBallSpeed);
    paddleWidth = width / 60;
    paddleHeight = height / 5;
    paddleSpeed = height * 0.015;
    maxBallSpeed = paddleWidth + (width / 60) * 1.5;
    ball.radius = width / 60;

    if (!hasInitializedDimensions) {
        hasInitializedDimensions = true;
        leftPaddleY = (height - paddleHeight) / 2;
        rightPaddleY = (height - paddleHeight) / 2;
        serveBall();
        return;
    }

    if (prevWidth > 0 && prevHeight > 0 && (prevWidth !== width || prevHeight !== height)) {
        const scaleX = width / prevWidth;
        const scaleY = height / prevHeight;
        ball.x = Math.max(ball.radius, Math.min(width - ball.radius, ball.x * scaleX));
        ball.y = Math.max(ball.radius, Math.min(height - ball.radius, ball.y * scaleY));
        ball.velocityX *= scaleX;
        ball.velocityY *= scaleY;
        leftPaddleY = Math.max(0, Math.min(height - paddleHeight, leftPaddleY * scaleY));
        rightPaddleY = Math.max(0, Math.min(height - paddleHeight, rightPaddleY * scaleY));
        if (padelRenderer) {
            padelRenderer.onResize(scaleX, scaleY);
        }
        if (isGameRunning || isPadelActive()) {
            if (isGameRunning) updateBallSpeed();
            render();
        }
    }
}

const mediaQuery = window.matchMedia("(max-width: 600px)");
function handleMediaQueryChange(e) {
    if (e.matches) {
        applyCanvasDimensions(300, 200);
    } else {
        applyCanvasDimensions(600, 400);
    }
}
mediaQuery.addEventListener("change", handleMediaQueryChange);
handleMediaQueryChange(mediaQuery);

// --- 2D Pong Rendering ---
function drawNet(color) {
    ctx.save();
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, paddleWidth * 0.4);
    ctx.setLineDash([canvas.height / 20, canvas.height / 25]);
    ctx.beginPath();
    ctx.moveTo(canvas.width / 2, 0);
    ctx.lineTo(canvas.width / 2, canvas.height);
    ctx.stroke();
    ctx.restore();
}

function drawPaddle(x, y, colors) {
    ctx.fillStyle = colors.fg;
    ctx.fillRect(x, y, paddleWidth, paddleHeight);
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.bg;
    ctx.strokeRect(x, y, paddleWidth, paddleHeight);
}

function drawBall(colors) {
    ctx.fillStyle = colors.fg;
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, ball.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.bg;
    ctx.stroke();
}

// --- Physics & Gameplay ---
function serveBall() {
    ball.x = canvas.width / 2;
    ball.y = canvas.height / 2;
    ball.velocityX = initialBallSpeed * (Math.random() < 0.5 ? 1 : -1);
    ball.velocityY = initialBallSpeed * (Math.random() < 0.5 ? 1 : -1);
}

function scorePoint(winner) {
    playSfx("score");
    numHits = 0;
    updateHitCount();
    if (isPadelRulesEnabled()) {
        padelRenderer.awardPoint(winner, syncPadelState());
        updateScoreDisplay();
        updateControlInstructions();
        dom.ballSpeed.innerText = "serve";
        return;
    }
    resetGame();
    if (winner === "left") leftScore++;
    else rightScore++;
    updateScoreDisplay();
}

function checkPaddleOverlap(paddleLeft, paddleY) {
    return (
        ball.x - ball.radius <= paddleLeft + paddleWidth &&
        ball.x + ball.radius >= paddleLeft &&
        ball.y + ball.radius >= paddleY &&
        ball.y - ball.radius <= paddleY + paddleHeight
    );
}

function collisionDetection() {
    if (ball.y + ball.radius > canvas.height || ball.y - ball.radius < 0) {
        const hitBottom = ball.y + ball.radius > canvas.height;
        const wallY = hitBottom ? canvas.height : 0;
        ball.velocityY = hitBottom ? -Math.abs(ball.velocityY) : Math.abs(ball.velocityY);
        ball.y = hitBottom ? canvas.height - ball.radius : ball.radius;

        if (isPadelRulesEnabled()) {
            const result = padelRenderer.onSideWallHit(ball.x, wallY, canvas.width, canvas.height);
            if (result.fault) {
                if (result.serveFault && !result.doubleFault) {
                    handleServeFaultRetry();
                    return;
                }
                scorePoint(result.winner);
                return;
            }
        }
        playSfx("wall");
    }

    if (isPadelRulesEnabled()) {
        const { leftX, rightX } = padelRenderer.getPaddlePositions(canvas.width, paddleWidth);
        for (const side of ["left", "right"]) {
            if (!padelRenderer.canPaddleHit(side, ball)) continue;
            const paddleLeft = side === "left" ? leftX : rightX;
            const paddleY = side === "left" ? leftPaddleY : rightPaddleY;

            if (checkPaddleOverlap(paddleLeft, paddleY)) {
                const rawOffset = (ball.y - (paddleY + paddleHeight / 2)) / (paddleHeight / 2);
                const collidePoint = Math.max(-1, Math.min(1, rawOffset));
                const isHumanPaddle = side === "left" || !isAiActive;
                let shotType = "normal";
                if (isHumanPaddle) {
                    if (isBoastArmed()) {
                        shotType = "boast";
                        boastArmedUntil = 0;
                    } else if (isSliceArmed()) {
                        shotType = "slice";
                        sliceArmedUntil = 0;
                    }
                } else {
                    const roll = Math.random();
                    if (roll < 0.14 && (ball.y < canvas.height * 0.28 || ball.y > canvas.height * 0.72)) {
                        shotType = "boast";
                    } else if (roll < 0.30) {
                        shotType = "slice";
                    }
                }

                const hit = padelRenderer.applyPaddleHit(side, collidePoint, syncPadelState(), shotType);
                updateBallSpeed();
                numHits++;
                updateHitCount();
                playSfx(hit.type === "slice" ? "slice" : "paddle");
                return;
            }
        }

        if (ball.x - ball.radius <= 0 || ball.x + ball.radius >= canvas.width) {
            const wallSide = ball.x - ball.radius <= 0 ? "left" : "right";
            const res = padelRenderer.onBackWallHit(wallSide, syncPadelState());
            if (res.glassBounce) {
                playSfx("wall");
                updateBallSpeed();
                return;
            }
            if (res.serveFault && !res.doubleFault) {
                handleServeFaultRetry();
                return;
            }
            if (res.pointOver) {
                scorePoint(res.winner);
            }
            return;
        }
        return;
    }

    const hittingLeft = ball.velocityX < 0;
    const paddleY = hittingLeft ? leftPaddleY : rightPaddleY;
    const paddleLeft = hittingLeft ? 0 : canvas.width - paddleWidth;

    if (checkPaddleOverlap(paddleLeft, paddleY)) {
        const rawOffset = (ball.y - (paddleY + paddleHeight / 2)) / (paddleHeight / 2);
        const collidePoint = Math.max(-1, Math.min(1, rawOffset));
        const angleRad = collidePoint * (Math.PI / 3);
        const direction = hittingLeft ? 1 : -1;
        const nextSpeed = Math.min(maxBallSpeed, Math.hypot(ball.velocityX, ball.velocityY) * 1.1);

        ball.velocityX = direction * nextSpeed * Math.cos(angleRad);
        ball.velocityY = nextSpeed * Math.sin(angleRad);
        ball.x = hittingLeft ? paddleWidth + ball.radius : canvas.width - paddleWidth - ball.radius;

        updateBallSpeed();
        numHits++;
        updateHitCount();
        playSfx("paddle");
        return;
    }

    if (ball.x - ball.radius < 0) {
        scorePoint("right");
    } else if (ball.x + ball.radius > canvas.width) {
        scorePoint("left");
    }
}

function updateScoreDisplay() {
    if (!dom.score) return;
    if (isPadelRulesEnabled()) {
        const { text, isGoldenPoint } = padelRenderer.getScoreDisplay();
        dom.score.innerText = text;
        dom.score.classList.toggle("golden-point", isGoldenPoint);
        return;
    }
    dom.score.innerText = `Score: ${leftScore}:${rightScore}`;
    dom.score.classList.remove("golden-point");
}

function updateBallSpeed() {
    const currentSpeed = Math.hypot(ball.velocityX, ball.velocityY);
    dom.ballSpeed.innerText = `${((currentSpeed / computedBallSpeed) * 100).toFixed(0)}%`;
}

function updateHitCount() {
    dom.hitCount.innerText = numHits;
}

function resetGame() {
    serveBall();
    numHits = 0;
    updateHitCount();
    updateBallSpeed();
}

function syncKeyboardVelocities() {
    const leftDir = (keys.leftDown ? 1 : 0) - (keys.leftUp ? 1 : 0);
    if (leftPaddleTargetY === null) {
        leftPaddleVelocity = leftDir * paddleSpeed;
    }
    if (!isAiActive && rightPaddleTargetY === null) {
        const rightDir = (keys.rightDown ? 1 : 0) - (keys.rightUp ? 1 : 0);
        rightPaddleVelocity = rightDir * paddleSpeed;
    }
}

function movePaddle() {
    if (leftPaddleTargetY !== null) {
        const dy = leftPaddleTargetY - (leftPaddleY + paddleHeight / 2);
        leftPaddleVelocity = Math.abs(dy) > paddleSpeed ? Math.sign(dy) * paddleSpeed : 0;
    }

    if (rightPaddleTargetY !== null && !isAiActive) {
        const dy = rightPaddleTargetY - (rightPaddleY + paddleHeight / 2);
        rightPaddleVelocity = Math.abs(dy) > paddleSpeed ? Math.sign(dy) * paddleSpeed : 0;
    }

    leftPaddleY = Math.max(0, Math.min(canvas.height - paddleHeight, leftPaddleY + leftPaddleVelocity));
    rightPaddleY = Math.max(0, Math.min(canvas.height - paddleHeight, rightPaddleY + rightPaddleVelocity));
}

function doAiAction() {
    const paddleCenter = rightPaddleY + paddleHeight / 2;
    const aiSpeed = paddleSpeed * 0.55;
    if (ball.y < paddleCenter - aiSpeed) {
        rightPaddleVelocity = -aiSpeed;
    } else if (ball.y > paddleCenter + aiSpeed) {
        rightPaddleVelocity = aiSpeed;
    } else {
        rightPaddleVelocity = 0;
    }
}

function update() {
    if (isPadelRulesEnabled() && padelRenderer.updateServe(syncPadelState(), FIXED_STEP_MS)) {
        movePaddle();
        padelRenderer.updateServe(syncPadelState(), 0);
        return;
    }

    if (isAiActive) {
        doAiAction();
    }
    movePaddle();

    ball.x += ball.velocityX;
    ball.y += ball.velocityY;

    if (isPadelRulesEnabled()) {
        const phys = padelRenderer.stepBallPhysics(syncPadelState());
        if (phys.pointOver) {
            scorePoint(phys.winner);
            return;
        }
        if (phys.turfBounce) {
            playSfx("turf");
        }
    }

    collisionDetection();
}

function render() {
    if (isPadelActive()) {
        renderState.width = canvas.width;
        renderState.height = canvas.height;
        renderState.paddleWidth = paddleWidth;
        renderState.paddleHeight = paddleHeight;
        renderState.leftPaddleY = leftPaddleY;
        renderState.rightPaddleY = rightPaddleY;
        renderState.colors = courtColors;
        renderState.isGameRunning = isGameRunning;
        renderState.isPaused = isPaused;
        renderState.isAiActive = isAiActive;
        renderState.boastArmed = isPadelRulesEnabled() && isBoastArmed();
        renderState.sliceArmed = isPadelRulesEnabled() && isSliceArmed();
        padelRenderer.render(ctx, renderState);
        return;
    }

    if (!isGameRunning) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        return;
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawNet(courtColors.fg);
    drawPaddle(0, leftPaddleY, courtColors);
    drawPaddle(canvas.width - paddleWidth, rightPaddleY, courtColors);
    drawBall(courtColors);

    if (isPaused) {
        ctx.fillStyle = courtColors.fg;
        ctx.strokeStyle = courtColors.bg;
        ctx.lineWidth = 3;
        ctx.font = `${Math.max(14, (canvas.width / 25) | 0)}px "Press Start 2P", monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.strokeText("PAUSED", canvas.width / 2, canvas.height / 2);
        ctx.fillText("PAUSED", canvas.width / 2, canvas.height / 2);
    }
}

function needsRenderLoop() {
    return (isGameRunning && !isPaused) || Boolean(padelRenderer && padelRenderer.isAnimating(isPaused));
}

function tick(now) {
    if (!lastFrameTime) lastFrameTime = now;
    const dt = Math.min(now - lastFrameTime, FIXED_STEP_MS * 3);
    lastFrameTime = now;

    if (isGameRunning && !isPaused) {
        physicsAccumulator += dt;
        while (physicsAccumulator >= FIXED_STEP_MS) {
            update();
            physicsAccumulator -= FIXED_STEP_MS;
        }
    }

    render();

    if (needsRenderLoop()) {
        rafId = requestAnimationFrame(tick);
    } else {
        rafId = null;
        lastFrameTime = 0;
        physicsAccumulator = 0;
        if (!isGameRunning && !isPadelActive()) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
    }
}

function ensureRenderLoop() {
    if (rafId !== null) return;
    lastFrameTime = 0;
    physicsAccumulator = 0;
    rafId = requestAnimationFrame(tick);
}

function stopRenderLoop() {
    if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
    }
    lastFrameTime = 0;
    physicsAccumulator = 0;
}

function updateControlInstructions() {
    if (!dom.instructions) return;
    if (isPadelRulesEnabled()) {
        dom.instructions.textContent = padelRenderer.getControlHint(isGameRunning, isAiActive);
        return;
    }
    if (!isGameRunning) {
        dom.instructions.textContent = "1P: W/S or ↑/↓ | 2P: Left W/S, Right ↑/↓ | or Touch";
    } else if (isAiActive) {
        dom.instructions.textContent = "Move: W/S, ↑/↓, or Touch | Space: Pause | R: Reset | M: SFX";
    } else {
        dom.instructions.textContent = "Left: W/S | Right: ↑/↓ | Space: Pause | R: Reset | M: SFX";
    }
}

function clearHeldKeys() {
    keys.leftUp = false;
    keys.leftDown = false;
    keys.rightUp = false;
    keys.rightDown = false;
    keys.shift = false;
    keys.boastB = false;
    keys.sliceC = false;
    boastArmedUntil = 0;
    sliceArmedUntil = 0;
    leftPaddleVelocity = 0;
    if (!isAiActive) rightPaddleVelocity = 0;
}

function setupPaddleControls() {
    document.addEventListener("keydown", function (evt) {
        if (isGameRunning && (evt.key === "ArrowUp" || evt.key === "ArrowDown" || evt.key === " ")) {
            evt.preventDefault();
        }
        if (evt.metaKey || evt.ctrlKey || evt.altKey) return;

        // Hidden Easter egg: typing "padel" anywhere toggles 3D Padel mode ad-hoc
        if (evt.key.length === 1 && /^[a-z]$/i.test(evt.key)) {
            easterEggBuffer = (easterEggBuffer + evt.key.toLowerCase()).slice(-5);
            if (easterEggBuffer === "padel") {
                easterEggBuffer = "";
                togglePadelMode();
                return;
            }
        }

        if (evt.key === "Shift") {
            keys.shift = true;
            boastArmedUntil = performance.now() + 260;
        } else if (evt.key === "b" || evt.key === "B") {
            keys.boastB = true;
            boastArmedUntil = performance.now() + 260;
        } else if (evt.key === "c" || evt.key === "C") {
            keys.sliceC = true;
            sliceArmedUntil = performance.now() + 260;
        }

        if (isGameRunning && !evt.repeat) {
            if ((evt.key === " " || evt.key === "Enter") && tryLaunchPadelServe()) return;
            if (evt.key === " " || evt.key === "Escape") { togglePause(); return; }
            if (evt.key === "r" || evt.key === "R") { resetMatch(); return; }
            if (evt.key === "m" || evt.key === "M") { toggleMute(); return; }
        }

        switch (evt.key) {
            case "w": case "W": keys.leftUp = true; break;
            case "s": case "S": keys.leftDown = true; break;
            case "ArrowUp":
                if (isAiActive) keys.leftUp = true;
                else keys.rightUp = true;
                break;
            case "ArrowDown":
                if (isAiActive) keys.leftDown = true;
                else keys.rightDown = true;
                break;
        }
        syncKeyboardVelocities();
    });

    document.addEventListener("keyup", function (evt) {
        if (isGameRunning && evt.key === " ") {
            evt.preventDefault();
        }
        if (evt.key === "Shift") keys.shift = false;
        else if (evt.key === "b" || evt.key === "B") keys.boastB = false;
        else if (evt.key === "c" || evt.key === "C") keys.sliceC = false;

        switch (evt.key) {
            case "w": case "W": keys.leftUp = false; break;
            case "s": case "S": keys.leftDown = false; break;
            case "ArrowUp":
                if (isAiActive) keys.leftUp = false;
                else keys.rightUp = false;
                break;
            case "ArrowDown":
                if (isAiActive) keys.leftDown = false;
                else keys.rightDown = false;
                break;
        }
        syncKeyboardVelocities();
    });
}

function mapScreenToCourt(screenX, screenY) {
    if (isPadelActive()) {
        return padelRenderer.screenToCourt(screenX, screenY, canvas.width, canvas.height);
    }
    return { x: screenX, y: screenY };
}

function setupTouchControls() {
    canvas.addEventListener("touchstart", (e) => {
        if (tryLaunchPadelServe()) {
            e.preventDefault();
            return;
        }
        handleTouch(e);
    }, { passive: false });
    canvas.addEventListener("touchmove", handleTouch, { passive: false });
    canvas.addEventListener("touchend", handleTouch, { passive: false });
    canvas.addEventListener("touchcancel", handleTouch, { passive: false });
}

function handleTouch(e) {
    e.preventDefault();
    let newLeftTarget = null;
    let newRightTarget = null;

    const rect = canvas.getBoundingClientRect();
    const scaleY = canvas.height / rect.height;
    const scaleX = canvas.width / rect.width;

    for (let i = 0; i < e.touches.length; i++) {
        const touch = e.touches[i];
        const { x: touchX, y: touchY } = mapScreenToCourt(
            (touch.clientX - rect.left) * scaleX,
            (touch.clientY - rect.top) * scaleY
        );
        if (isAiActive || touchX < canvas.width / 2) newLeftTarget = touchY;
        else newRightTarget = touchY;
    }

    leftPaddleTargetY = newLeftTarget;
    rightPaddleTargetY = newRightTarget;

    if (leftPaddleTargetY === null && leftPaddleVelocity !== 0) leftPaddleVelocity = 0;
    if (rightPaddleTargetY === null && rightPaddleVelocity !== 0 && !isAiActive) rightPaddleVelocity = 0;
}

function startGame() {
    if (isGameRunning) return;
    isGameRunning = true;
    isPaused = false;
    initAudio();
    dom.playContainer.style.display = "none";
    dom.gameControls.hidden = false;
    dom.pauseBtn.textContent = "Pause";
    updateSoundButton();
    if (isPadelRulesEnabled()) {
        padelRenderer.resetMatch(syncPadelState());
        updateScoreDisplay();
        dom.ballSpeed.innerText = "serve";
    } else {
        updateBallSpeed();
    }
    updateControlInstructions();
    ensureRenderLoop();
}

function togglePause() {
    if (!isGameRunning) return;
    isPaused = !isPaused;
    physicsAccumulator = 0;
    dom.pauseBtn.textContent = isPaused ? "Resume" : "Pause";
    render();
    if (needsRenderLoop()) ensureRenderLoop();
}

function resetMatch() {
    isGameRunning = false;
    isPaused = false;
    leftScore = 0;
    rightScore = 0;
    leftPaddleY = (canvas.height - paddleHeight) / 2;
    rightPaddleY = (canvas.height - paddleHeight) / 2;
    leftPaddleTargetY = null;
    rightPaddleTargetY = null;
    clearHeldKeys();
    resetGame();
    if (padelRenderer) padelRenderer.resetMatch(null);
    updateScoreDisplay();
    dom.ballSpeed.innerText = "n/a";
    dom.gameControls.hidden = true;
    dom.playContainer.style.display = "";
    updateControlInstructions();
    if (!needsRenderLoop()) stopRenderLoop();
    render();
}

let isMouseDown = false;

function stopMouseDrag() {
    isMouseDown = false;
    leftPaddleTargetY = null;
    rightPaddleTargetY = null;
    syncKeyboardVelocities();
}

function setupMouseControls() {
    canvas.addEventListener("mousedown", (e) => {
        if (tryLaunchPadelServe()) return;
        isMouseDown = true;
        handleMouse(e);
    });
    canvas.addEventListener("mousemove", (e) => {
        if (isMouseDown) handleMouse(e);
    });
    canvas.addEventListener("mouseup", stopMouseDrag);
    canvas.addEventListener("mouseleave", stopMouseDrag);
}

function handleMouse(e) {
    const rect = canvas.getBoundingClientRect();
    const { x: mouseX, y: mouseY } = mapScreenToCourt(
        (e.clientX - rect.left) * (canvas.width / rect.width),
        (e.clientY - rect.top) * (canvas.height / rect.height)
    );

    if (isAiActive || mouseX < canvas.width / 2) {
        leftPaddleTargetY = mouseY;
        rightPaddleTargetY = null;
        if (!isAiActive) rightPaddleVelocity = 0;
    } else {
        rightPaddleTargetY = mouseY;
        leftPaddleTargetY = null;
        leftPaddleVelocity = 0;
    }
}

dom.play2P.addEventListener("click", (e) => { e.currentTarget.blur(); isAiActive = false; startGame(); });
dom.play1P.addEventListener("click", (e) => { e.currentTarget.blur(); isAiActive = true; startGame(); });
dom.pauseBtn.addEventListener("click", (e) => { e.currentTarget.blur(); togglePause(); });
dom.resetBtn.addEventListener("click", (e) => { e.currentTarget.blur(); resetMatch(); });
dom.soundBtn.addEventListener("click", (e) => { e.currentTarget.blur(); toggleMute(); });
dom.padelToggle.addEventListener("click", (e) => { e.currentTarget.blur(); togglePadelMode(); });
window.addEventListener("blur", clearHeldKeys);

const themeObserver = new MutationObserver(() => {
    refreshCourtColors();
    if (isGameRunning || isPadelActive()) render();
});
themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"]
});

updateSoundButton();
updatePadelButton();
setupPaddleControls();
setupTouchControls();
setupMouseControls();

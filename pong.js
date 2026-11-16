const canvas = document.getElementById("pongCanvas");
const ctx = canvas.getContext("2d");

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

const ball = {
    x: 0,
    y: 0,
    radius: 0,
    velocityX: 0,
    velocityY: 0
};

let numHits = 0;
let hasInitializedDimensions = false;

let gameInterval;
let isGameRunning = false;
let isPaused = false;
let isAiActive = false;

// --- 8-bit Web Audio SFX ---
const SFX_STORAGE_KEY = "pong_muted";
const SFX_PRESETS = {
    paddle: { freq: 459, duration: 0.045 },
    wall: { freq: 226, duration: 0.04 },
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
    const btn = document.getElementById("soundButton");
    if (!btn) return;
    btn.textContent = isMuted ? "SFX: Off" : "SFX: On";
    btn.setAttribute(
        "aria-label",
        isMuted ? "Unmute sound effects" : "Mute sound effects"
    );
}

function toggleMute() {
    isMuted = !isMuted;
    localStorage.setItem(SFX_STORAGE_KEY, String(isMuted));
    if (!isMuted) {
        initAudio();
    }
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
        if (isGameRunning) {
            updateBallSpeed();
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

// --- Theme-Aware Rendering ---
function getCourtColors() {
    const isLight = document.documentElement.getAttribute("data-theme") === "light";
    return isLight
        ? { fg: "#262626", bg: "#f0f0f0" }
        : { fg: "#EEE", bg: "#262626" };
}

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
    ctx.arc(ball.x, ball.y, ball.radius, 0, Math.PI * 2, false);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = colors.bg;
    ctx.stroke();
}

// --- Physics & Gameplay ---
function serveBall() {
    ball.x = canvas.width / 2;
    ball.y = canvas.height / 2;
    const dirX = Math.random() < 0.5 ? 1 : -1;
    const dirY = Math.random() < 0.5 ? 1 : -1;
    ball.velocityX = initialBallSpeed * dirX;
    ball.velocityY = initialBallSpeed * dirY;
}

function collisionDetection() {
    if (ball.y + ball.radius > canvas.height) {
        ball.velocityY = -Math.abs(ball.velocityY);
        ball.y = canvas.height - ball.radius;
        playSfx("wall");
    } else if (ball.y - ball.radius < 0) {
        ball.velocityY = Math.abs(ball.velocityY);
        ball.y = ball.radius;
        playSfx("wall");
    }

    const hittingLeft = ball.velocityX < 0;
    const paddleY = hittingLeft ? leftPaddleY : rightPaddleY;
    const paddleLeft = hittingLeft ? 0 : canvas.width - paddleWidth;
    const paddleRight = hittingLeft ? paddleWidth : canvas.width;

    if (
        ball.x - ball.radius <= paddleRight &&
        ball.x + ball.radius >= paddleLeft &&
        ball.y + ball.radius >= paddleY &&
        ball.y - ball.radius <= paddleY + paddleHeight
    ) {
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
        playSfx("score");
        resetGame();
        increaseRightScore();
    } else if (ball.x + ball.radius > canvas.width) {
        playSfx("score");
        resetGame();
        increaseLeftScore();
    }
}

function updateScoreDisplay() {
    document.getElementById("score").innerText = `Score: ${leftScore}:${rightScore}`;
}

function increaseLeftScore() {
    leftScore++;
    updateScoreDisplay();
}

function increaseRightScore() {
    rightScore++;
    updateScoreDisplay();
}

function updateBallSpeed() {
    const currentSpeed = Math.hypot(ball.velocityX, ball.velocityY);
    const speedPercentage = (currentSpeed / computedBallSpeed) * 100;
    document.getElementById("ball_speed").innerText = speedPercentage.toFixed(0) + "%";
}

function updateHitCount() {
    document.getElementById("hit_count").innerText = numHits;
}

function resetGame() {
    serveBall();
    numHits = 0;
    updateHitCount();
    updateBallSpeed();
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
    if (isAiActive) {
        doAiAction();
    }
    movePaddle();

    ball.x += ball.velocityX;
    ball.y += ball.velocityY;

    collisionDetection();
}

function render() {
    const colors = getCourtColors();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawNet(colors.fg);
    drawPaddle(0, leftPaddleY, colors);
    drawPaddle(canvas.width - paddleWidth, rightPaddleY, colors);
    drawBall(colors);

    if (isPaused) {
        ctx.fillStyle = colors.fg;
        ctx.strokeStyle = colors.bg;
        ctx.lineWidth = 3;
        ctx.font = `${Math.max(14, Math.floor(canvas.width / 25))}px "Press Start 2P", monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.strokeText("PAUSED", canvas.width / 2, canvas.height / 2);
        ctx.fillText("PAUSED", canvas.width / 2, canvas.height / 2);
    }
}

function game() {
    if (!isPaused) {
        update();
    }
    render();
}

function updateControlInstructions() {
    const el = document.getElementById("controlInstructions");
    if (!el) return;
    if (!isGameRunning) {
        el.textContent = "1P: W/S or ↑/↓ | 2P: Left W/S, Right ↑/↓ | or Touch";
    } else if (isAiActive) {
        el.textContent = "Move: W/S, ↑/↓, or Touch | Space: Pause | R: Reset | M: SFX";
    } else {
        el.textContent = "Left: W/S | Right: ↑/↓ | Space: Pause | R: Reset | M: SFX";
    }
}

function setupPaddleControls() {
    document.addEventListener("keydown", function (evt) {
        if (isGameRunning && (evt.key === "ArrowUp" || evt.key === "ArrowDown" || evt.key === " ")) {
            evt.preventDefault();
        }

        if (evt.metaKey || evt.ctrlKey || evt.altKey) return;

        if (isGameRunning && !evt.repeat) {
            if (evt.key === " " || evt.key === "Escape") {
                togglePause();
                return;
            }
            if (evt.key === "r" || evt.key === "R") {
                resetMatch();
                return;
            }
            if (evt.key === "m" || evt.key === "M") {
                toggleMute();
                return;
            }
        }

        switch (evt.key) {
            case "w":
            case "W":
                leftPaddleVelocity = -paddleSpeed;
                break;
            case "s":
            case "S":
                leftPaddleVelocity = paddleSpeed;
                break;
            case "ArrowUp":
                if (isAiActive) {
                    leftPaddleVelocity = -paddleSpeed;
                } else {
                    rightPaddleVelocity = -paddleSpeed;
                }
                break;
            case "ArrowDown":
                if (isAiActive) {
                    leftPaddleVelocity = paddleSpeed;
                } else {
                    rightPaddleVelocity = paddleSpeed;
                }
                break;
        }
    });
    document.addEventListener("keyup", function (evt) {
        switch (evt.key) {
            case "w":
            case "W":
            case "s":
            case "S":
                leftPaddleVelocity = 0;
                break;
            case "ArrowUp":
            case "ArrowDown":
                if (isAiActive) {
                    leftPaddleVelocity = 0;
                } else {
                    rightPaddleVelocity = 0;
                }
                break;
        }
    });
}

function setupTouchControls() {
    canvas.addEventListener("touchstart", handleTouch, { passive: false });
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
        const touchX = (touch.clientX - rect.left) * scaleX;
        const touchY = (touch.clientY - rect.top) * scaleY;

        if (isAiActive || touchX < canvas.width / 2) {
            newLeftTarget = touchY;
        } else {
            newRightTarget = touchY;
        }
    }

    leftPaddleTargetY = newLeftTarget;
    rightPaddleTargetY = newRightTarget;

    if (leftPaddleTargetY === null && leftPaddleVelocity !== 0) {
        leftPaddleVelocity = 0;
    }
    if (rightPaddleTargetY === null && rightPaddleVelocity !== 0 && !isAiActive) {
        rightPaddleVelocity = 0;
    }
}

function startGame() {
    if (isGameRunning) return;
    isGameRunning = true;
    isPaused = false;
    initAudio();
    document.getElementById("playButtonContainer").style.display = "none";
    document.getElementById("gameControls").hidden = false;
    document.getElementById("pauseButton").textContent = "Pause";
    updateSoundButton();
    updateControlInstructions();
    updateBallSpeed();

    // 60 FPS.
    gameInterval = setInterval(game, 1000 / 60);
}

function togglePause() {
    if (!isGameRunning) return;
    isPaused = !isPaused;
    document.getElementById("pauseButton").textContent = isPaused ? "Resume" : "Pause";
    render();
}

function resetMatch() {
    clearInterval(gameInterval);
    isGameRunning = false;
    isPaused = false;
    leftScore = 0;
    rightScore = 0;
    leftPaddleY = (canvas.height - paddleHeight) / 2;
    rightPaddleY = (canvas.height - paddleHeight) / 2;
    leftPaddleVelocity = 0;
    rightPaddleVelocity = 0;
    leftPaddleTargetY = null;
    rightPaddleTargetY = null;
    resetGame();
    updateScoreDisplay();
    document.getElementById("ball_speed").innerText = "n/a";
    document.getElementById("gameControls").hidden = true;
    document.getElementById("playButtonContainer").style.display = "";
    updateControlInstructions();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
}

let isMouseDown = false;

function stopMouseDrag() {
    isMouseDown = false;
    leftPaddleTargetY = null;
    rightPaddleTargetY = null;
    leftPaddleVelocity = 0;
    if (!isAiActive) {
        rightPaddleVelocity = 0;
    }
}

function setupMouseControls() {
    canvas.addEventListener("mousedown", (e) => {
        isMouseDown = true;
        handleMouse(e);
    });
    canvas.addEventListener("mousemove", (e) => {
        if (isMouseDown) {
            handleMouse(e);
        }
    });
    canvas.addEventListener("mouseup", stopMouseDrag);
    canvas.addEventListener("mouseleave", stopMouseDrag);
}

function handleMouse(e) {
    const rect = canvas.getBoundingClientRect();
    const scaleY = canvas.height / rect.height;
    const scaleX = canvas.width / rect.width;

    const mouseX = (e.clientX - rect.left) * scaleX;
    const mouseY = (e.clientY - rect.top) * scaleY;

    if (isAiActive || mouseX < canvas.width / 2) {
        leftPaddleTargetY = mouseY;
        rightPaddleTargetY = null;
        if (!isAiActive) {
            rightPaddleVelocity = 0;
        }
    } else {
        rightPaddleTargetY = mouseY;
        leftPaddleTargetY = null;
        leftPaddleVelocity = 0;
    }
}

document.getElementById("playButton2P").addEventListener("click", () => {
    isAiActive = false;
    startGame();
});
document.getElementById("playButton1P").addEventListener("click", () => {
    isAiActive = true;
    startGame();
});
document.getElementById("pauseButton").addEventListener("click", togglePause);
document.getElementById("resetButton").addEventListener("click", resetMatch);
document.getElementById("soundButton").addEventListener("click", toggleMute);

const themeObserver = new MutationObserver(() => {
    if (isGameRunning) {
        render();
    }
});
themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"]
});

updateSoundButton();
setupPaddleControls();
setupTouchControls();
setupMouseControls();

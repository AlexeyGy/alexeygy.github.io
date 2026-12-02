/**
 * Ad-hoc 3D isometric Padel mode (renderer + authentic Padel physics & rules) for Pong.
 * Pure Canvas 2D orthographic projection with offscreen static layer caching — zero dependencies.
 * Loaded dynamically via `import("./padel.js")` only when the user triggers Padel mode.
 */

const TRANSITION_MS = 900;
const DROP_IN_MS = 340;
const GOLDEN_TRANSITION_MS = 550;
const AI_SERVE_DELAY_MS = 900;
const FENCE_FLASH_MS = 650;
const GLASS_GLOW_MS = 420;

const TARGET_YAW = -0.46;   // ~ -26.4 deg: 1P (left) in foreground, AI (right) in background
const TARGET_PITCH = 0.94;  // ~  53.9 deg: classic isometric elevation
const TARGET_SCALE = 0.78;  // fits full 3D court + glass walls cleanly inside 3:2 canvas
const TARGET_OFFSET_Y = 0.063;

const CORNER_GLASS_RATIO = 0.22; // 0..22% and 78..100% are glass; 22..78% are side fence
const SERVICE_LINE_RATIO = 0.16; // service lines inset 16% from back glass walls
const PADDLE_INSET_RATIO = 0.14; // paddles stand in front of back glass for rebounds & boasts
const MAX_PADEL_ANGLE = 0.62;    // ~35.5 deg max deflection (reduces accidental own-fence shanks)
const PADEL_POINTS = ["0", "15", "30", "40"];

const PALETTE = {
    turfBlue: [24, 110, 204],
    turfGold: [74, 52, 10],         // deep burnished bronze-gold for Golden Point (high contrast for yellow ball)
    apronBlue: [13, 59, 110],
    apronGold: [38, 25, 4],
    slabFrontBlue: [9, 42, 80],
    slabFrontGold: [26, 17, 3],
    slabSideBlue: [12, 53, 99],
    slabSideGold: [32, 21, 4],
    lineNormal: [244, 248, 255],
    lineGold: [255, 215, 64],
    wallBaseBlue: [15, 76, 146],
    wallBaseGold: [64, 46, 12],
    wallFrameBlue: [66, 165, 245],
    wallFrameGold: [255, 202, 40],
    wallFrameDarkBlue: [21, 101, 192],
    wallFrameDarkGold: [148, 106, 14],
    fenceFrame: "#90a4ae",
    fenceWireStroke: "rgba(215, 230, 244, 0.48)",
    wallFarGlass: "rgba(38, 132, 232, 0.72)",
    wallFarGlassSide: "rgba(25, 110, 206, 0.78)",
    wallNearGlass: "rgba(56, 152, 245, 0.24)",
    glassSheen: "rgba(255, 255, 255, 0.22)",
    netStroke: "rgba(235, 245, 255, 0.38)",
    netPost: "#d7e6f7",
    ballYellow: [230, 255, 42],
    ballHighlight: [252, 255, 195],
    ballShade: [152, 178, 0],
    leftPaddleBody: [30, 46, 66],
    leftPaddleTop: [0, 212, 255],
    rightPaddleBody: [42, 34, 58],
    rightPaddleTop: [255, 138, 80],
    paddleSideShade: [15, 25, 42]
};

const RGB_CACHE = new Map();

function clamp(v, min, max) {
    return v < min ? min : (v > max ? max : v);
}

function lerp(a, b, t) {
    return a + (b - a) * t;
}

function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function easeOutBack(t) {
    const u = t - 1;
    return 1 + 2.4 * u * u * u + 1.4 * u * u;
}

function parseHexRgb(hex) {
    let rgb = RGB_CACHE.get(hex);
    if (rgb) return rgb;
    const clean = hex.charCodeAt(0) === 35 ? hex.slice(1) : hex;
    const full = clean.length === 3
        ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
        : clean;
    const n = parseInt(full, 16);
    rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    RGB_CACHE.set(hex, rgb);
    return rgb;
}

function lerpRgb(from, to, t) {
    if (t <= 0) return `rgb(${from[0]},${from[1]},${from[2]})`;
    if (t >= 1) return `rgb(${to[0]},${to[1]},${to[2]})`;
    const r = (from[0] + (to[0] - from[0]) * t + 0.5) | 0;
    const g = (from[1] + (to[1] - from[1]) * t + 0.5) | 0;
    const b = (from[2] + (to[2] - from[2]) * t + 0.5) | 0;
    return `rgb(${r},${g},${b})`;
}

/**
 * Solves vertical velocity `vz` and gravity `g` so a ball starting at `z0`
 * arcs up to `peakH` and lands at `z = 0` after horizontal travel `distanceX`.
 */
function solveBallisticArc(z0, peakH, distanceX, absVx) {
    const ticks = clamp(distanceX / Math.max(1.2, absVx), 10, 120);
    const dh1 = Math.max(6, peakH - z0);
    const dh2 = Math.max(10, peakH);
    const s1 = Math.sqrt(dh1);
    const tUp = ticks * (s1 / (s1 + Math.sqrt(dh2)));
    const g = (2 * dh1) / (tUp * tUp);
    return { vz: g * tUp, g };
}

// --- Zero-Allocation Orthographic Camera & Projection Primitives ---

function createReusableCamera() {
    return {
        width: 0, height: 0, e: -1,
        scale: 1, cosY: 1, sinY: 0, cosP: 1, sinP: 0,
        halfW: 0, halfH: 0, offsetY: 0, centerY: 0
    };
}

function updateCamera(cam, width, height, e) {
    if (cam.width === width && cam.height === height && cam.e === e) return;
    const zoomCurve = Math.sin(e * (Math.PI / 2));
    const pitch = zoomCurve * TARGET_PITCH;
    const yaw = e * e * TARGET_YAW;
    cam.width = width;
    cam.height = height;
    cam.e = e;
    cam.scale = lerp(1, TARGET_SCALE, zoomCurve);
    cam.cosY = Math.cos(yaw);
    cam.sinY = Math.sin(yaw);
    cam.cosP = Math.cos(pitch);
    cam.sinP = Math.sin(pitch);
    cam.halfW = width * 0.5;
    cam.halfH = height * 0.5;
    cam.offsetY = e * TARGET_OFFSET_Y * height;
    cam.centerY = cam.halfH + cam.offsetY;
}

function projX(cam, x, y) {
    const cx = x - cam.halfW;
    const cy = y - cam.halfH;
    return cam.halfW + (cx * cam.cosY - cy * cam.sinY) * cam.scale;
}

function projY(cam, x, y, z) {
    const cx = x - cam.halfW;
    const cy = y - cam.halfH;
    const ry = cx * cam.sinY + cy * cam.cosY;
    return cam.centerY + (ry * cam.cosP - z * cam.sinP) * cam.scale;
}

function addSegment3D(ctx, cam, x1, y1, z1, x2, y2, z2) {
    ctx.moveTo(projX(cam, x1, y1), projY(cam, x1, y1, z1));
    ctx.lineTo(projX(cam, x2, y2), projY(cam, x2, y2, z2));
}

function addQuadPath3D(ctx, cam, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3) {
    ctx.moveTo(projX(cam, x0, y0), projY(cam, x0, y0, z0));
    ctx.lineTo(projX(cam, x1, y1), projY(cam, x1, y1, z1));
    ctx.lineTo(projX(cam, x2, y2), projY(cam, x2, y2, z2));
    ctx.lineTo(projX(cam, x3, y3), projY(cam, x3, y3, z3));
    ctx.closePath();
}

function fillStrokeQuad3D(ctx, cam, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, fill, stroke, lineWidth = 1) {
    ctx.beginPath();
    addQuadPath3D(ctx, cam, x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3);
    if (fill) {
        ctx.fillStyle = fill;
        ctx.fill();
    }
    if (stroke) {
        ctx.strokeStyle = stroke;
        ctx.lineWidth = lineWidth;
        ctx.stroke();
    }
}

function strokeLine3D(ctx, cam, x1, y1, z1, x2, y2, z2, stroke, lineWidth) {
    ctx.beginPath();
    addSegment3D(ctx, cam, x1, y1, z1, x2, y2, z2);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
}

function createOffscreenCanvas() {
    if (typeof document === "undefined" || !document.createElement) return null;
    const c = document.createElement("canvas");
    const cCtx = c && typeof c.getContext === "function" ? c.getContext("2d") : null;
    return cCtx ? { canvas: c, ctx: cCtx, key: "" } : null;
}

// --- Batched 3D Court, Wall, Net, Paddle, & Ball Drawing ---

function drawWallSegment(ctx, cam, x1, y1, x2, y2, h, opts) {
    if (h <= 0.5) return;
    const {
        fill, frameColor, baseColor,
        isFence = false, panels = 1, showSheen = false,
        baseKickHeight = 0, faultFlash = 0, glassGlow = 0
    } = opts;

    let effectiveFill = fill;
    let effectiveFrame = frameColor;
    if (faultFlash > 0) {
        effectiveFill = `rgba(255,64,64,${(0.28 + 0.52 * faultFlash).toFixed(2)})`;
        effectiveFrame = `rgba(255,110,90,${(0.7 + 0.3 * faultFlash).toFixed(2)})`;
    } else if (glassGlow > 0) {
        effectiveFill = `rgba(110,215,255,${(0.35 + 0.45 * glassGlow).toFixed(2)})`;
        effectiveFrame = `rgba(230,255,42,${(0.6 + 0.4 * glassGlow).toFixed(2)})`;
    }

    fillStrokeQuad3D(ctx, cam, x1, y1, 0, x2, y2, 0, x2, y2, h, x1, y1, h, effectiveFill, effectiveFrame, 1.5);

    if (baseKickHeight > 0 && baseColor) {
        fillStrokeQuad3D(ctx, cam, x1, y1, 0, x2, y2, 0, x2, y2, baseKickHeight, x1, y1, baseKickHeight, baseColor, null);
    }

    if (panels > 1) {
        ctx.beginPath();
        for (let i = 1; i < panels; i++) {
            const f = i / panels;
            const mx = lerp(x1, x2, f);
            const my = lerp(y1, y2, f);
            addSegment3D(ctx, cam, mx, my, 0, mx, my, h);
        }
        ctx.strokeStyle = effectiveFrame;
        ctx.lineWidth = 1.4;
        ctx.stroke();
    }

    if (isFence) {
        // Batch all vertical + horizontal fence wires into 1 single stroke call
        ctx.beginPath();
        for (let c = 1; c < 4; c++) {
            const f = c / 4;
            const mx = lerp(x1, x2, f);
            const my = lerp(y1, y2, f);
            addSegment3D(ctx, cam, mx, my, 0, mx, my, h);
        }
        for (let r = 1; r <= 3; r++) {
            const z = (h * r) / 4;
            addSegment3D(ctx, cam, x1, y1, z, x2, y2, z);
        }
        ctx.strokeStyle = faultFlash > 0
            ? `rgba(255,220,180,${(0.6 + 0.4 * faultFlash).toFixed(2)})`
            : PALETTE.fenceWireStroke;
        ctx.lineWidth = 0.9;
        ctx.stroke();
    } else if (showSheen) {
        // Batch both glass sheen streaks into 1 single stroke call
        ctx.beginPath();
        addSegment3D(ctx, cam, lerp(x1, x2, 0.18), lerp(y1, y2, 0.18), h * 0.22, lerp(x1, x2, 0.32), lerp(y1, y2, 0.32), h * 0.86);
        addSegment3D(ctx, cam, lerp(x1, x2, 0.62), lerp(y1, y2, 0.62), h * 0.22, lerp(x1, x2, 0.76), lerp(y1, y2, 0.76), h * 0.86);
        ctx.strokeStyle = PALETTE.glassSheen;
        ctx.lineWidth = 2;
        ctx.stroke();
    }

    strokeLine3D(ctx, cam, x1, y1, h, x2, y2, h, effectiveFrame, 2.2);
}

function drawSteppedSideWall(ctx, cam, width, y, glassH, fenceH, isNear, theme, leftFlash, rightFlash) {
    const cornerLen = width * CORNER_GLASS_RATIO;
    const midX = width * 0.5;
    const fillGlass = isNear ? PALETTE.wallNearGlass : PALETTE.wallFarGlassSide;
    const fillFence = isNear ? "rgba(50,82,118,0.16)" : "rgba(28,56,88,0.44)";
    const kick = isNear ? 0 : glassH * 0.09;

    drawWallSegment(ctx, cam, 0, y, cornerLen, y, glassH, {
        fill: fillGlass, frameColor: theme.wallFrame, baseColor: theme.wallBase,
        showSheen: true, baseKickHeight: kick
    });
    drawWallSegment(ctx, cam, cornerLen, y, midX, y, fenceH, {
        fill: fillFence, frameColor: PALETTE.fenceFrame, baseColor: theme.wallBase,
        isFence: true, baseKickHeight: kick, faultFlash: leftFlash
    });
    drawWallSegment(ctx, cam, midX, y, width - cornerLen, y, fenceH, {
        fill: fillFence, frameColor: PALETTE.fenceFrame, baseColor: theme.wallBase,
        isFence: true, baseKickHeight: kick, faultFlash: rightFlash
    });
    drawWallSegment(ctx, cam, width - cornerLen, y, width, y, glassH, {
        fill: fillGlass, frameColor: theme.wallFrame, baseColor: theme.wallBase,
        showSheen: true, baseKickHeight: kick
    });
}

function drawCourtFloor(ctx, cam, width, height, e, theme) {
    if (e <= 0.01) return;
    const slabDepth = height * 0.05 * e;
    const pad = width * 0.012 * e;
    const alpha = clamp(e * 1.25, 0, 1);
    const needsAlpha = alpha < 0.999;

    if (needsAlpha) {
        ctx.save();
        ctx.globalAlpha = alpha;
    }

    if (slabDepth > 0.5) {
        fillStrokeQuad3D(ctx, cam, -pad, height + pad, 0, width + pad, height + pad, 0, width + pad, height + pad, -slabDepth, -pad, height + pad, -slabDepth, theme.slabFront, theme.wallFrameDark, 1);
        fillStrokeQuad3D(ctx, cam, -pad, -pad, 0, -pad, height + pad, 0, -pad, height + pad, -slabDepth, -pad, -pad, -slabDepth, theme.slabSide, theme.wallFrameDark, 1);
    }

    fillStrokeQuad3D(ctx, cam, -pad, -pad, 0, width + pad, -pad, 0, width + pad, height + pad, 0, -pad, height + pad, 0, theme.apron, null);
    fillStrokeQuad3D(ctx, cam, 0, 0, 0, width, 0, 0, width, height, 0, 0, height, 0, theme.turf, theme.line, Math.max(1.2, width / 350));

    // Batch alternating mowed turf stripes into 1 fill call
    const stripeW = width / 6;
    ctx.beginPath();
    for (let i = 0; i < 6; i += 2) {
        addQuadPath3D(ctx, cam, i * stripeW, 0, 0, (i + 1) * stripeW, 0, 0, (i + 1) * stripeW, height, 0, i * stripeW, height, 0);
    }
    ctx.fillStyle = "rgba(255,255,255,0.045)";
    ctx.fill();

    // Batch all 3 white Padel court lines into 1 stroke call
    const svc = width * SERVICE_LINE_RATIO;
    ctx.beginPath();
    addSegment3D(ctx, cam, svc, 0, 0, svc, height, 0);
    addSegment3D(ctx, cam, width - svc, 0, 0, width - svc, height, 0);
    addSegment3D(ctx, cam, svc, height * 0.5, 0, width - svc, height * 0.5, 0);
    ctx.strokeStyle = theme.line;
    ctx.lineWidth = Math.max(1.2, width / 320);
    ctx.stroke();

    if (needsAlpha) ctx.restore();
}

function drawNet3D(ctx, cam, width, height, netH, e, colors, theme) {
    const midX = width * 0.5;

    if (e < 0.7) {
        ctx.save();
        ctx.globalAlpha = 0.35 * (1 - e / 0.7);
        ctx.strokeStyle = colors.fg;
        ctx.lineWidth = Math.max(2, (width / 60) * 0.4);
        ctx.setLineDash([height / 20, height / 25]);
        ctx.beginPath();
        addSegment3D(ctx, cam, midX, 0, 0, midX, height, 0);
        ctx.stroke();
        ctx.restore();
    }

    if (netH <= 0.5) return;

    fillStrokeQuad3D(ctx, cam, midX, 0, 0, midX, height, 0, midX, height, netH, midX, 0, netH, "rgba(10,22,40,0.32)", null);

    // Batch all 11 vertical + 3 horizontal net lines into 1 stroke call
    ctx.beginPath();
    for (let i = 1; i < 12; i++) {
        const y = (height * i) / 12;
        addSegment3D(ctx, cam, midX, y, 0, midX, y, netH);
    }
    for (let r = 1; r <= 3; r++) {
        const z = (netH * r) / 4;
        addSegment3D(ctx, cam, midX, 0, z, midX, height, z);
    }
    ctx.strokeStyle = PALETTE.netStroke;
    ctx.lineWidth = 0.8;
    ctx.stroke();

    strokeLine3D(ctx, cam, midX, 0, netH, midX, height, netH, theme.line, Math.max(2, width / 220));

    // Batch both net posts into 1 stroke call
    const postH = netH * 1.12;
    ctx.beginPath();
    addSegment3D(ctx, cam, midX, 0, 0, midX, 0, postH);
    addSegment3D(ctx, cam, midX, height, 0, midX, height, postH);
    ctx.strokeStyle = PALETTE.netPost;
    ctx.lineWidth = Math.max(2.2, width / 200);
    ctx.stroke();
}

function drawPaddle3D(ctx, cam, x, y, w, h, paddleH3D, isLeft, e, colors, shotAccent) {
    const fgRgb = parseHexRgb(colors.fg);
    const bodyColor = lerpRgb(fgRgb, isLeft ? PALETTE.leftPaddleBody : PALETTE.rightPaddleBody, e);
    let topColor = lerpRgb(fgRgb, isLeft ? PALETTE.leftPaddleTop : PALETTE.rightPaddleTop, e);
    let strokeColor = e > 0.5 ? "rgba(255,255,255,0.45)" : colors.bg;
    if (e > 0.4) {
        if (shotAccent === "boast") {
            topColor = "#e6ff2a";
            strokeColor = "#ffd54f";
        } else if (shotAccent === "slice") {
            topColor = "#80f5ff";
            strokeColor = "#e0faff";
        }
    }
    const sideShade = lerpRgb(fgRgb, PALETTE.paddleSideShade, e);

    if (e > 0.1) {
        const off = paddleH3D * 0.18;
        fillStrokeQuad3D(ctx, cam, x + off, y + off, 0.2, x + w + off, y + off, 0.2, x + w + off, y + h + off, 0.2, x + off, y + h + off, 0.2, `rgba(5,18,38,${(0.35 * e).toFixed(2)})`, null);
    }

    if (paddleH3D <= 0.5) {
        fillStrokeQuad3D(ctx, cam, x, y, 0, x + w, y, 0, x + w, y + h, 0, x, y + h, 0, colors.fg, colors.bg, 2);
        return;
    }

    fillStrokeQuad3D(ctx, cam, x, y + h, 0, x + w, y + h, 0, x + w, y + h, paddleH3D, x, y + h, paddleH3D, sideShade, strokeColor, 1);
    fillStrokeQuad3D(ctx, cam, x, y, 0, x, y + h, 0, x, y + h, paddleH3D, x, y, paddleH3D, bodyColor, strokeColor, 1);
    fillStrokeQuad3D(ctx, cam, x, y, paddleH3D, x + w, y, paddleH3D, x + w, y + h, paddleH3D, x, y + h, paddleH3D, topColor, strokeColor, 1.2);

    if (e > 0.45) {
        // Batch all 4 perforated racket dots into 1 fill call
        const dotR = Math.max(1, cam.width / 420);
        const dotZ = paddleH3D * 0.5;
        ctx.beginPath();
        for (let i = 1; i <= 4; i++) {
            const dy = y + (h * i) * 0.2;
            const px = projX(cam, x, dy);
            const py = projY(cam, x, dy, dotZ);
            ctx.moveTo(px + dotR, py);
            ctx.arc(px, py, dotR, 0, Math.PI * 2);
        }
        ctx.fillStyle = `rgba(230,255,42,${(0.55 * ((e - 0.45) / 0.55)).toFixed(2)})`;
        ctx.fill();
    }
}

function drawBallShadow(ctx, cam, ballX, ballY, radius, ballZ, e) {
    if (e <= 0.05) return;
    const heightFactor = 1 / (1 + ballZ / (cam.height * 0.18));
    const rx = Math.max(1.5, radius * cam.scale * 0.95 * heightFactor);
    const ry = Math.max(1, rx * cam.cosP);
    ctx.fillStyle = `rgba(5,18,40,${(0.42 * e * heightFactor).toFixed(2)})`;
    ctx.beginPath();
    ctx.ellipse(projX(cam, ballX, ballY), projY(cam, ballX, ballY, 0.2), rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
}

function renderBallToContext(ctx, cx, cy, screenR, e, colors) {
    if (e < 0.08) {
        ctx.fillStyle = colors.fg;
        ctx.beginPath();
        ctx.arc(cx, cy, screenR, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = colors.bg;
        ctx.stroke();
        return;
    }

    const fgRgb = parseHexRgb(colors.fg);
    const grad = ctx.createRadialGradient(
        cx - screenR * 0.32, cy - screenR * 0.32, screenR * 0.12,
        cx, cy, screenR
    );
    grad.addColorStop(0, lerpRgb(fgRgb, PALETTE.ballHighlight, e));
    grad.addColorStop(0.55, lerpRgb(fgRgb, PALETTE.ballYellow, e));
    grad.addColorStop(1, lerpRgb(fgRgb, PALETTE.ballShade, e));

    ctx.beginPath();
    ctx.arc(cx, cy, screenR, 0, Math.PI * 2);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = Math.max(1, screenR * 0.14);
    ctx.strokeStyle = e > 0.5 ? "rgba(40,56,0,0.7)" : colors.bg;
    ctx.stroke();

    if (e > 0.45 && screenR >= 4) {
        ctx.strokeStyle = `rgba(255,255,255,${(0.75 * ((e - 0.45) / 0.55)).toFixed(2)})`;
        ctx.lineWidth = Math.max(0.8, screenR * 0.14);
        ctx.beginPath();
        ctx.arc(cx - screenR * 0.2, cy, screenR * 0.55, -0.8, 0.8);
        ctx.stroke();
    }
}

function drawServeAimGuide(ctx, cam, ball, aimAngle, width, isRisky) {
    const guideLen = width * 0.28;
    const endX = ball.x + Math.cos(aimAngle) * guideLen;
    const endY = ball.y + Math.sin(aimAngle) * guideLen;
    const sx = projX(cam, ball.x, ball.y);
    const sy = projY(cam, ball.x, ball.y, 6);
    const ex = projX(cam, endX, endY);
    const ey = projY(cam, endX, endY, 6);

    ctx.save();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = isRisky ? "rgba(255,120,80,0.9)" : "rgba(230,255,42,0.9)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    ctx.setLineDash([]);
    const ang = Math.atan2(ey - sy, ex - sx);
    ctx.fillStyle = isRisky ? "#ff7850" : "#e6ff2a";
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - 8 * Math.cos(ang - 0.45), ey - 8 * Math.sin(ang - 0.45));
    ctx.lineTo(ex - 8 * Math.cos(ang + 0.45), ey - 8 * Math.sin(ang + 0.45));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function drawRipples(ctx, cam, ripples, now) {
    for (let i = ripples.length - 1; i >= 0; i--) {
        const rip = ripples[i];
        const age = (now - rip.bornAt) / rip.duration;
        if (age >= 1) {
            ripples.splice(i, 1);
            continue;
        }
        const px = projX(cam, rip.x, rip.y);
        const py = projY(cam, rip.x, rip.y, rip.z);
        const radius = lerp(rip.minR, rip.maxR, age) * cam.scale;
        ctx.strokeStyle = `rgba(${rip.rgb},${(1 - age).toFixed(2)})`;
        ctx.lineWidth = Math.max(1.2, 2.4 * (1 - age));
        ctx.beginPath();
        if (rip.plane === "floor") {
            ctx.ellipse(px, py, radius, radius * cam.cosP, 0, 0, Math.PI * 2);
        } else {
            ctx.arc(px, py, radius, 0, Math.PI * 2);
        }
        ctx.stroke();
    }
}

function drawBanner(ctx, width, height, text, subtext, color, alpha, yFrac) {
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const mainSize = Math.max(10, (width / 38) | 0);
    ctx.font = `${mainSize}px "Press Start 2P", monospace`;
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(8,18,34,0.9)";
    const y = height * yFrac;
    ctx.strokeText(text, width * 0.5, y);
    ctx.fillStyle = color;
    ctx.fillText(text, width * 0.5, y);

    if (subtext) {
        const subSize = Math.max(8, (width / 58) | 0);
        ctx.font = `${subSize}px "Press Start 2P", monospace`;
        ctx.lineWidth = 3;
        ctx.strokeText(subtext, width * 0.5, y + mainSize * 1.45);
        ctx.fillStyle = "#f4f8ff";
        ctx.fillText(subtext, width * 0.5, y + mainSize * 1.45);
    }
    ctx.restore();
}

function getDecay(map, key, duration, now) {
    const born = map.get(key);
    if (!born) return 0;
    const age = (now - born) / duration;
    if (age >= 1) {
        map.delete(key);
        return 0;
    }
    return 1 - age;
}

// --- Padel Mode Factory (State, Physics, Rules, & Cached 3D Renderer) ---

export function createPadelRenderer() {
    let enabled = false;
    let morphProgress = 0; // 0 = flat 2D Pong, 1 = full 3D Isometric Padel
    let animStart = 0;
    let animFrom = 0;
    let animTo = 0;
    let animating = false;
    let dropInStart = 0;
    let dropInLanded = false;

    let goldenBlend = 0;
    let lastRenderTime = 0;
    let cachedThemeKey = -1;
    let cachedTheme = null;

    // Match & scoring state
    let leftGames = 0;
    let rightGames = 0;
    let leftPts = 0;
    let rightPts = 0;
    let server = "left";
    let serveFaults = 0;
    let phase = "rally"; // "serve" | "serve_flight" | "rally"
    let lastHitter = "left";
    let serveElapsedMs = 0;
    let aimPhase = 0;

    // Real 3D ball vertical physics, slice spin, & back-wall/boast state
    let ballZ = 20;
    let ballVz = 0;
    let ballG = 0.06;
    let bouncesOnSide = 0;
    let prevBallSide = "left";
    let offBackWallSide = null;
    let boastBy = null;
    let boastOverOwnPaddle = null;
    let isSlicedBall = false;
    let sliceSpin = 0;
    const trailX = new Float32Array(3);
    const trailY = new Float32Array(3);
    const trailZ = new Float32Array(3);
    let trailLen = 0;
    let trailTick = 0;

    const ripples = [];
    const fenceFlashes = new Map();
    const backWallGlows = new Map();
    let callout = null;

    // Reusable camera & offscreen static layer caches
    const cam = createReusableCamera();
    const paddlePos = { leftX: 0, rightX: 0 };
    const farLayer = createOffscreenCanvas();
    const netLayer = createOffscreenCanvas();
    const nearLayer = createOffscreenCanvas();
    const ballSprite = createOffscreenCanvas();
    let ballSpriteHalf = 0;

    const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");

    function isGoldenPoint() {
        return leftPts === 3 && rightPts === 3;
    }

    function isServeFromDeuceSide() {
        return (leftPts + rightPts) % 2 === 0;
    }

    function showCallout(text, subtext = "", color = "#e6ff2a", duration = 1400) {
        callout = { text, subtext, color, bornAt: performance.now(), duration };
    }

    function addRipple(x, y, z, plane, minR, maxR, duration, rgb, now = performance.now()) {
        ripples.push({ x, y, z, plane, minR, maxR, duration, rgb, bornAt: now });
    }

    function getPaddlePositions(width, paddleWidth) {
        const inset = width * PADDLE_INSET_RATIO * easeInOutCubic(morphProgress);
        paddlePos.leftX = inset;
        paddlePos.rightX = width - paddleWidth - inset;
        return paddlePos;
    }

    function getThemeColors() {
        if (cachedTheme && cachedThemeKey === goldenBlend) return cachedTheme;
        const g = easeInOutCubic(goldenBlend);
        cachedThemeKey = goldenBlend;
        cachedTheme = {
            turf: lerpRgb(PALETTE.turfBlue, PALETTE.turfGold, g),
            apron: lerpRgb(PALETTE.apronBlue, PALETTE.apronGold, g),
            slabFront: lerpRgb(PALETTE.slabFrontBlue, PALETTE.slabFrontGold, g),
            slabSide: lerpRgb(PALETTE.slabSideBlue, PALETTE.slabSideGold, g),
            line: lerpRgb(PALETTE.lineNormal, PALETTE.lineGold, g),
            wallBase: lerpRgb(PALETTE.wallBaseBlue, PALETTE.wallBaseGold, g),
            wallFrame: lerpRgb(PALETTE.wallFrameBlue, PALETTE.wallFrameGold, g),
            wallFrameDark: lerpRgb(PALETTE.wallFrameDarkBlue, PALETTE.wallFrameDarkGold, g)
        };
        return cachedTheme;
    }

    function invalidateCaches() {
        if (farLayer) farLayer.key = "";
        if (netLayer) netLayer.key = "";
        if (nearLayer) nearLayer.key = "";
        if (ballSprite) ballSprite.key = "";
    }

    function ensureStaticLayers(width, height, wallHeight, fenceHeight, netHeight, colors, theme) {
        const key = `${width}x${height}:${goldenBlend}`;

        if (farLayer && farLayer.key !== key) {
            farLayer.canvas.width = width;
            farLayer.canvas.height = height;
            farLayer.ctx.clearRect(0, 0, width, height);
            drawCourtFloor(farLayer.ctx, cam, width, height, 1, theme);
            drawSteppedSideWall(farLayer.ctx, cam, width, 0, wallHeight, fenceHeight, false, theme, 0, 0);
            drawWallSegment(farLayer.ctx, cam, width, 0, width, height, wallHeight, {
                fill: PALETTE.wallFarGlass, frameColor: theme.wallFrame, baseColor: theme.wallBase,
                panels: 3, showSheen: true, baseKickHeight: wallHeight * 0.09
            });
            farLayer.key = key;
        }

        if (netLayer && netLayer.key !== key) {
            netLayer.canvas.width = width;
            netLayer.canvas.height = height;
            netLayer.ctx.clearRect(0, 0, width, height);
            drawNet3D(netLayer.ctx, cam, width, height, netHeight, 1, colors, theme);
            netLayer.key = key;
        }

        if (nearLayer && nearLayer.key !== key) {
            nearLayer.canvas.width = width;
            nearLayer.canvas.height = height;
            nearLayer.ctx.clearRect(0, 0, width, height);
            drawWallSegment(nearLayer.ctx, cam, 0, 0, 0, height, wallHeight, {
                fill: PALETTE.wallNearGlass, frameColor: theme.wallFrame,
                panels: 3, showSheen: true
            });
            drawSteppedSideWall(nearLayer.ctx, cam, width, height, wallHeight, fenceHeight, true, theme, 0, 0);
            nearLayer.key = key;
        }
    }

    function ensureBallSprite(radius, colors) {
        if (!ballSprite) return false;
        const screenR = Math.max(2.5, radius * cam.scale);
        const key = `${screenR.toFixed(2)}`;
        if (ballSprite.key === key) return true;
        const half = Math.ceil(screenR + 3);
        const size = half * 2;
        ballSprite.canvas.width = size;
        ballSprite.canvas.height = size;
        ballSprite.ctx.clearRect(0, 0, size, size);
        renderBallToContext(ballSprite.ctx, half, half, screenR, 1, colors);
        ballSpriteHalf = half;
        ballSprite.key = key;
        return true;
    }

    function drawBallFast(ctx, ballX, ballY, radius, z, e, colors, settled) {
        const px = projX(cam, ballX, ballY);
        const py = projY(cam, ballX, ballY, z + radius * 0.85 * e);
        if (settled && ensureBallSprite(radius, colors)) {
            ctx.drawImage(ballSprite.canvas, px - ballSpriteHalf, py - ballSpriteHalf);
            return;
        }
        renderBallToContext(ctx, px, py, Math.max(2.5, radius * cam.scale), e, colors);
    }

    function drawBallAndTrail(ctx, ball, displayBallZ, e, colors, settled) {
        if (isSlicedBall && trailLen > 0 && e > 0.35) {
            for (let i = trailLen - 1; i >= 0; i--) {
                const alpha = (0.38 - i * 0.11).toFixed(2);
                const tr = Math.max(1.5, ball.radius * cam.scale * (0.68 - i * 0.16));
                const tx = projX(cam, trailX[i], trailY[i]);
                const ty = projY(cam, trailX[i], trailY[i], trailZ[i] * e + ball.radius * 0.85 * e);
                ctx.fillStyle = `rgba(128,245,255,${alpha})`;
                ctx.beginPath();
                ctx.arc(tx, ty, tr, 0, Math.PI * 2);
                ctx.fill();
            }
        }
        drawBallFast(ctx, ball.x, ball.y, ball.radius, displayBallZ, e, colors, settled);
    }

    function updateMorph(now) {
        if (!animating) return;
        const duration = reducedMotionQuery.matches ? 150 : TRANSITION_MS;
        const elapsed = clamp((now - animStart) / duration, 0, 1);
        morphProgress = lerp(animFrom, animTo, elapsed);
        if (elapsed >= 1) {
            morphProgress = animTo;
            animating = false;
        }
    }

    function updateGoldenBlend(now) {
        const dt = lastRenderTime > 0 ? clamp(now - lastRenderTime, 0, 64) : 16;
        lastRenderTime = now;
        const target = isGoldenPoint() ? 1 : 0;
        if (goldenBlend === target) return;
        const step = dt / (reducedMotionQuery.matches ? 100 : GOLDEN_TRANSITION_MS);
        goldenBlend = target > goldenBlend
            ? Math.min(1, goldenBlend + step)
            : Math.max(0, goldenBlend - step);
    }

    // --- Serve Geometry & Rules ---

    function getServeGeometry(width, height) {
        const deuce = isServeFromDeuceSide();
        const svc = width * SERVICE_LINE_RATIO;
        const midX = width * 0.5;
        const midY = height * 0.5;
        const isLeft = server === "left";
        const serverInBottom = isLeft ? deuce : !deuce;

        return {
            serverYMin: serverInBottom ? midY : 0,
            serverYMax: serverInBottom ? height : midY,
            targetBox: {
                x0: isLeft ? midX : svc,
                x1: isLeft ? width - svc : midX,
                y0: serverInBottom ? 0 : midY,
                y1: serverInBottom ? midY : height
            },
            targetCenterY: serverInBottom ? height * 0.25 : height * 0.75
        };
    }

    function getServeAimAngle(ball, width, height, overrideU = null) {
        const { targetBox } = getServeGeometry(width, height);
        const targetIsTop = targetBox.y0 === 0;
        const outerX = server === "left" ? width * (1 - CORNER_GLASS_RATIO) : width * CORNER_GLASS_RATIO;
        const outerY = targetIsTop ? 0 : height;
        const tX = server === "left" ? targetBox.x1 : targetBox.x0;
        const tY = targetIsTop ? height * 0.44 : height * 0.56;

        const wideAngle = Math.atan2(outerY - ball.y, outerX - ball.x);
        const tAngle = Math.atan2(tY - ball.y, tX - ball.x);
        const delta = Math.atan2(Math.sin(wideAngle - tAngle), Math.cos(wideAngle - tAngle));
        const u = overrideU !== null ? overrideU : lerp(0.05, 1.12, (Math.sin(aimPhase) + 1) * 0.5);
        return { angle: tAngle + u * delta, isRisky: u > 0.96 };
    }

    function clearRallyFlags() {
        bouncesOnSide = 0;
        offBackWallSide = null;
        boastBy = null;
        boastOverOwnPaddle = null;
        isSlicedBall = false;
        sliceSpin = 0;
        trailLen = 0;
        trailTick = 0;
    }

    function prepareServe(state, announce = false) {
        phase = "serve";
        lastHitter = server;
        serveElapsedMs = 0;
        aimPhase = 0;
        clearRallyFlags();

        const geom = getServeGeometry(state.width, state.height);
        const serverCenterY = (geom.serverYMin + geom.serverYMax) * 0.5;
        const { leftX, rightX } = getPaddlePositions(state.width, state.paddleWidth);

        if (server === "left") {
            state.setLeftPaddleY(serverCenterY - state.paddleHeight * 0.5);
            state.ball.x = leftX + state.paddleWidth + state.ball.radius * 1.3;
        } else {
            state.setRightPaddleY(serverCenterY - state.paddleHeight * 0.5);
            state.ball.x = rightX - state.ball.radius * 1.3;
        }
        state.ball.y = serverCenterY;
        state.ball.velocityX = 0;
        state.ball.velocityY = 0;
        prevBallSide = server;
        ballZ = state.height * 0.055;
        ballVz = 0;

        if (announce) {
            if (isGoldenPoint()) {
                showCallout("GOLDEN POINT!", `${server === "left" ? "P1" : "P2"} SERVES`, "#ffd54f", 1800);
            } else if (serveFaults === 1) {
                showCallout("2ND SERVE", `${isServeFromDeuceSide() ? "DEUCE" : "AD"} COURT`, "#ffb74d", 1100);
            }
        }
    }

    function resetMatch(state) {
        leftGames = 0;
        rightGames = 0;
        leftPts = 0;
        rightPts = 0;
        server = "left";
        serveFaults = 0;
        ripples.length = 0;
        fenceFlashes.clear();
        backWallGlows.clear();
        callout = null;
        clearRallyFlags();
        if (state) {
            prepareServe(state, false);
            showCallout("PADEL MATCH", "P1 SERVES · DEUCE", "#e6ff2a", 1400);
        }
    }

    function syncMidRally(ball, width, height) {
        phase = "rally";
        const movingRight = ball.velocityX >= 0;
        lastHitter = movingRight ? "left" : "right";
        prevBallSide = ball.x < width * 0.5 ? "left" : "right";
        clearRallyFlags();

        const targetMargin = width * PADDLE_INSET_RATIO;
        const distToTargetZone = movingRight
            ? (width - targetMargin) - ball.x
            : ball.x - targetMargin;

        if (distToTargetZone <= width * 0.08) {
            // Ball is already deep near the receiver's wall — treat as post-bounce so glass rebound stays legal
            bouncesOnSide = 1;
            ballZ = height * 0.05;
            ballVz = height * 0.004;
            ballG = height * 0.0002;
            return;
        }

        ballZ = height * 0.06;
        const travelDist = clamp(distToTargetZone * 0.78, width * 0.14, width * 0.48);
        const arc = solveBallisticArc(ballZ, height * 0.14, travelDist, Math.abs(ball.velocityX));
        ballVz = arc.vz;
        ballG = arc.g;
    }

    function onResize(scaleX, scaleY) {
        ballZ *= scaleY;
        ballVz *= scaleY;
        ballG *= scaleY;
        trailLen = 0;
        invalidateCaches();
    }

    function isHumanServing(isAiActive) {
        return phase === "serve" && (server === "left" || !isAiActive);
    }

    function launchServe(state, overrideU = null) {
        if (phase !== "serve") return false;
        const { angle } = getServeAimAngle(state.ball, state.width, state.height, overrideU);
        const speed = state.computedBallSpeed;
        state.ball.velocityX = Math.cos(angle) * speed;
        state.ball.velocityY = Math.sin(angle) * speed;
        phase = "serve_flight";
        lastHitter = server;
        prevBallSide = server;
        clearRallyFlags();

        ballZ = state.height * 0.055;
        const arc = solveBallisticArc(ballZ, state.height * 0.15, state.width * 0.50, Math.abs(state.ball.velocityX));
        ballVz = arc.vz;
        ballG = arc.g;
        return true;
    }

    function updateServe(state, dtMs) {
        if (phase !== "serve") return false;
        aimPhase += dtMs * 0.0034;
        serveElapsedMs += dtMs;

        const geom = getServeGeometry(state.width, state.height);
        const minY = geom.serverYMin;
        const maxY = Math.max(minY, geom.serverYMax - state.paddleHeight);
        const { leftX, rightX } = getPaddlePositions(state.width, state.paddleWidth);

        if (server === "left") {
            const clampedY = clamp(state.leftPaddleY, minY, maxY);
            state.setLeftPaddleY(clampedY);
            state.ball.x = leftX + state.paddleWidth + state.ball.radius * 1.3;
            state.ball.y = clampedY + state.paddleHeight * 0.5;
            if (state.isAiActive && dtMs > 0) {
                const targetY = geom.targetCenterY - state.paddleHeight * 0.5;
                const diff = targetY - state.rightPaddleY;
                const step = state.paddleSpeed * 0.45;
                state.setRightPaddleY(Math.abs(diff) <= step ? targetY : state.rightPaddleY + Math.sign(diff) * step);
            }
        } else {
            if (state.isAiActive) {
                const targetY = (geom.serverYMin + geom.serverYMax) * 0.5 - state.paddleHeight * 0.5;
                const diff = targetY - state.rightPaddleY;
                const step = state.paddleSpeed * 0.5;
                state.setRightPaddleY(Math.abs(diff) <= step ? targetY : state.rightPaddleY + Math.sign(diff) * step);
            } else {
                state.setRightPaddleY(clamp(state.rightPaddleY, minY, maxY));
            }
            state.ball.x = rightX - state.ball.radius * 1.3;
            state.ball.y = state.rightPaddleY + state.paddleHeight * 0.5;

            if (state.isAiActive && serveElapsedMs >= AI_SERVE_DELAY_MS) {
                launchServe(state, lerp(0.15, 0.88, Math.random()));
                state.onServeLaunched();
                return false;
            }
        }
        return true;
    }

    // --- 3D Ball Physics, Boasts, Glass Rebounds, & Fence Faults ---

    function stepBallPhysics(state) {
        if (phase === "serve") return { pointOver: false };
        const { ball, width, height } = state;
        const currSide = ball.x < width * 0.5 ? "left" : "right";

        if (currSide !== prevBallSide) {
            prevBallSide = currSide;
            bouncesOnSide = 0;
            offBackWallSide = null;
            if (boastOverOwnPaddle && currSide !== boastOverOwnPaddle) {
                boastOverOwnPaddle = null;
            }
        }

        if (isSlicedBall) {
            if ((++trailTick & 1) === 0) {
                trailX[2] = trailX[1]; trailY[2] = trailY[1]; trailZ[2] = trailZ[1];
                trailX[1] = trailX[0]; trailY[1] = trailY[0]; trailZ[1] = trailZ[0];
                trailX[0] = ball.x;    trailY[0] = ball.y;    trailZ[0] = Math.max(0, ballZ);
                if (trailLen < 3) trailLen++;
            }
            if (sliceSpin !== 0) {
                const vx = Math.abs(ball.velocityX);
                const maxVy = Math.max(2, vx * 0.85);
                const accelY = (sliceSpin / height) * vx * vx;
                ball.velocityY = clamp(ball.velocityY + accelY, -maxVy, maxVy);
            }
        }

        ballZ += ballVz;
        ballVz -= ballG;

        if (ballZ <= 0) {
            ballZ = 0;
            if (isSlicedBall) {
                // Backspin slice skids low off the blue turf and kicks sideways like a víbora
                ballVz = Math.max(Math.abs(ballVz) * 0.56, height * 0.0026);
                if (bouncesOnSide === 0 && sliceSpin !== 0) {
                    const vx = Math.abs(ball.velocityX);
                    const maxVy = Math.max(2, vx * 0.9);
                    ball.velocityY = clamp(ball.velocityY + Math.sign(sliceSpin) * vx * 0.24, -maxVy, maxVy);
                    sliceSpin *= 0.25;
                }
            } else {
                ballVz = Math.max(Math.abs(ballVz) * 0.80, height * 0.0038);
            }
            bouncesOnSide++;

            if (bouncesOnSide >= 2) {
                addRipple(ball.x, ball.y, 0.3, "floor", ball.radius * 0.7, ball.radius * 3.6, 480, "255,82,82");
                const winner = currSide === "left" ? "right" : "left";
                showCallout("DOUBLE BOUNCE!", `POINT ${winner === "left" ? "P1" : "P2"}`, "#ff5252", 1450);
                return { pointOver: true, winner };
            }

            const bounceRgb = isSlicedBall ? "128,245,255" : "230,255,42";
            addRipple(ball.x, ball.y, 0.3, "floor", ball.radius * 0.6, ball.radius * 2.6, 340, bounceRgb);
            return { pointOver: false, turfBounce: true };
        }
        return { pointOver: false };
    }

    function canPaddleHit(side, ball) {
        if (boastBy === side || boastOverOwnPaddle === side) return false;
        const movingRight = ball.velocityX > 0;
        const incoming = side === "left" ? ball.velocityX < 0 : movingRight;
        const glassRebound = offBackWallSide === side && (side === "left" ? movingRight : ball.velocityX < 0);
        return incoming || glassRebound;
    }

    function applyPaddleHit(side, collidePoint, state, shotType = "normal") {
        const { ball, width, height, paddleWidth, computedBallSpeed, maxBallSpeed } = state;
        const { leftX, rightX } = getPaddlePositions(width, paddleWidth);
        const wasGlassSave = offBackWallSide === side;
        const normalizedShot = shotType === true ? "boast" : (shotType || "normal");

        if (phase === "serve_flight" && side !== server) {
            phase = "rally";
            serveFaults = 0;
        }

        const curved = Math.sign(collidePoint) * Math.pow(Math.abs(collidePoint), 1.35);
        const currentSpeed = Math.hypot(ball.velocityX, ball.velocityY);

        if (normalizedShot === "boast" && phase === "rally") {
            const backDir = side === "left" ? -1 : 1;
            const boastSpeed = Math.min(maxBallSpeed, Math.max(computedBallSpeed * 1.12, currentSpeed * 1.04));
            const angleRad = curved * 0.34;
            ball.velocityX = backDir * boastSpeed * Math.cos(angleRad);
            ball.velocityY = boastSpeed * Math.sin(angleRad);
            ball.x = side === "left"
                ? Math.max(ball.radius + 1, leftX - ball.radius - 1)
                : Math.min(width - ball.radius - 1, rightX + paddleWidth + ball.radius + 1);

            clearRallyFlags();
            boastBy = side;
            lastHitter = side;
            prevBallSide = side;
            ballZ = Math.max(ballZ, height * 0.055);
            ballVz = height * 0.004;
            ballG = height * 0.00018;
            return { type: "boast" };
        }

        const isSlice = normalizedShot === "slice";
        const angleScale = isSlice ? 0.65 : 1;
        const angleRad = curved * MAX_PADEL_ANGLE * angleScale;
        const forwardDir = side === "left" ? 1 : -1;
        const nextSpeed = isSlice
            ? Math.min(maxBallSpeed, Math.max(computedBallSpeed * 0.96, currentSpeed * 1.03))
            : Math.min(maxBallSpeed, Math.max(computedBallSpeed, currentSpeed * 1.08));
        ball.velocityX = forwardDir * nextSpeed * Math.cos(angleRad);
        ball.velocityY = nextSpeed * Math.sin(angleRad);
        ball.x = side === "left" ? leftX + paddleWidth + ball.radius : rightX - ball.radius;

        clearRallyFlags();
        lastHitter = side;
        prevBallSide = side;

        if (isSlice) {
            const paddleVel = side === "left" ? (state.leftPaddleVelocity || 0) : (state.rightPaddleVelocity || 0);
            let spinDir = 0;
            if (Math.abs(paddleVel) > 0.1) spinDir = Math.sign(paddleVel);
            else if (Math.abs(collidePoint) > 0.15) spinDir = Math.sign(collidePoint);
            else spinDir = ball.y < height * 0.5 ? 1 : -1;

            isSlicedBall = true;
            sliceSpin = spinDir * 0.38;
            ballZ = clamp(ballZ, height * 0.04, height * 0.10);
            // Low skimming arc over the net that bites into the blue turf near the service line
            const arc = solveBallisticArc(ballZ, height * 0.118, width * 0.53, Math.abs(ball.velocityX));
            ballVz = arc.vz;
            ballG = arc.g;
            showCallout(wasGlassSave ? "GLASS SLICE!" : "SLICE!", "LOW SKID SPIN", "#80f5ff", 1100);
            return { type: "slice" };
        }

        ballZ = clamp(ballZ, height * 0.04, height * 0.14);
        const arc = solveBallisticArc(
            ballZ,
            wasGlassSave ? height * 0.175 : height * 0.15,
            wasGlassSave ? width * 0.56 : width * 0.54,
            Math.abs(ball.velocityX)
        );
        ballVz = arc.vz;
        ballG = arc.g;

        if (wasGlassSave) {
            showCallout("GLASS SAVE!", `${side === "left" ? "P1" : "P2"} OFF THE WALL`, "#80d8ff", 1100);
        }
        return { type: wasGlassSave ? "glass_save" : "return" };
    }

    function onBackWallHit(wallSide, state) {
        const { ball, width, height, computedBallSpeed, maxBallSpeed } = state;
        const wallX = wallSide === "left" ? 0 : width;
        const forwardDir = wallSide === "left" ? 1 : -1;
        const now = performance.now();

        ball.x = wallSide === "left" ? ball.radius + 0.5 : width - ball.radius - 0.5;
        backWallGlows.set(wallSide, now);

        if (boastBy === wallSide) {
            const lobSpeed = Math.min(maxBallSpeed, Math.max(computedBallSpeed * 0.94, Math.hypot(ball.velocityX, ball.velocityY) * 0.90));
            ball.velocityX = forwardDir * Math.max(computedBallSpeed * 0.78, Math.abs(ball.velocityX) * 0.90);
            ball.velocityY = clamp(ball.velocityY * 0.62, -lobSpeed * 0.45, lobSpeed * 0.45);
            boastBy = null;
            boastOverOwnPaddle = wallSide;
            offBackWallSide = null;
            bouncesOnSide = 0;
            lastHitter = wallSide;

            ballZ = Math.max(ballZ, height * 0.08);
            const arc = solveBallisticArc(ballZ, height * 0.24, width * 0.72, Math.abs(ball.velocityX));
            ballVz = arc.vz;
            ballG = arc.g;

            addRipple(wallX, ball.y, ballZ, "wall", width * 0.015, width * 0.08, 460, "230,255,42", now);
            showCallout("BOAST!", "OFF THE BACK GLASS", "#80d8ff", 1250);
            return { pointOver: false, glassBounce: true };
        }

        if (bouncesOnSide === 1) {
            if (isSlicedBall) {
                // Backspin slice dies sharply off the back glass wall
                ball.velocityX = forwardDir * Math.max(computedBallSpeed * 0.36, Math.abs(ball.velocityX) * 0.60);
                ball.velocityY *= 0.85;
                ballVz = Math.max(ballVz * 0.65, height * 0.0018);
                sliceSpin = 0;
            } else {
                ball.velocityX = forwardDir * Math.max(computedBallSpeed * 0.55, Math.abs(ball.velocityX) * 0.84);
                ball.velocityY *= 0.92;
                ballVz = Math.max(ballVz, height * 0.003);
            }
            offBackWallSide = wallSide;

            const glowRgb = isSlicedBall ? "128,245,255" : "128,216,255";
            addRipple(wallX, ball.y, Math.max(height * 0.03, ballZ), "wall", width * 0.012, width * 0.065, 400, glowRgb, now);
            return { pointOver: false, glassBounce: true };
        }

        addRipple(wallX, ball.y, Math.max(height * 0.04, ballZ), "wall", width * 0.015, width * 0.075, 460, "255,82,82", now);
        if (phase === "serve_flight") {
            return handleServeFault(server === "left" ? "right" : "left", "LONG SERVE");
        }
        showCallout("OUT! BACK GLASS", `POINT ${wallSide === "left" ? "P1" : "P2"}`, "#ff5252", 1450);
        return { pointOver: true, winner: wallSide };
    }

    function onSideWallHit(x, y, width, height) {
        const edgeKey = y <= height * 0.5 ? "top" : "bottom";
        const cornerLen = width * CORNER_GLASS_RATIO;
        const inFenceZone = x >= cornerLen && x <= width - cornerLen;
        const now = performance.now();

        if (inFenceZone) {
            const fenceSide = x < width * 0.5 ? "left" : "right";
            const ownFence = fenceSide === lastHitter;
            const directOpponentFence = !ownFence && bouncesOnSide === 0;

            if (ownFence || directOpponentFence) {
                fenceFlashes.set(`${fenceSide}-${edgeKey}`, now);
                addRipple(x, y, Math.max(height * 0.04, ballZ), "wall", width * 0.012, width * 0.07, 460, "255,82,82", now);
                const winner = lastHitter === "left" ? "right" : "left";
                if (phase === "serve_flight") return handleServeFault(winner, "HIT FENCE");
                showCallout(
                    "FENCE FAULT!",
                    ownFence ? "HIT OWN FENCE" : "DIRECT FENCE HIT",
                    "#ff5252",
                    1450
                );
                return { fault: true, serveFault: false, winner };
            }
            if (phase === "serve_flight") {
                fenceFlashes.set(`${fenceSide}-${edgeKey}`, now);
                addRipple(x, y, Math.max(height * 0.04, ballZ), "wall", width * 0.012, width * 0.07, 460, "255,82,82", now);
                return handleServeFault(server === "left" ? "right" : "left", "HIT FENCE");
            }
        }

        if (isSlicedBall) {
            sliceSpin *= 0.4;
        }
        if (isActive() && morphProgress >= 0.25) {
            addRipple(x, y, Math.max(height * 0.035, ballZ), "wall", width * 0.01, width * 0.055, 380, "128,216,255", now);
        }
        return { fault: false };
    }

    function handleServeFault(receiverSide, reason = "FAULT") {
        serveFaults++;
        if (serveFaults === 1) {
            showCallout("SERVE FAULT!", `${reason} · 2ND SERVE`, "#ffb74d", 1300);
            return { fault: true, pointOver: false, serveFault: true, doubleFault: false };
        }
        serveFaults = 0;
        showCallout("DOUBLE FAULT!", `POINT ${receiverSide === "left" ? "P1" : "P2"}`, "#ff5252", 1450);
        return { fault: true, pointOver: true, serveFault: true, doubleFault: true, winner: receiverSide };
    }

    function awardPoint(winner, state) {
        serveFaults = 0;
        const wasGolden = isGoldenPoint();
        const isLeft = winner === "left";
        const winnerPts = isLeft ? leftPts : rightPts;

        if (winnerPts === 3) {
            if (isLeft) leftGames++; else rightGames++;
            leftPts = 0;
            rightPts = 0;
            server = server === "left" ? "right" : "left";
            const label = isLeft ? "P1" : "P2";
            showCallout(wasGolden ? `GOLDEN POINT! ${label}` : `GAME ${label}!`, `GAMES ${leftGames}:${rightGames}`, "#ffd54f", 1700);
        } else if (isLeft) {
            leftPts++;
        } else {
            rightPts++;
        }

        prepareServe(state, isGoldenPoint());
    }

    function getScoreDisplay() {
        const gp = isGoldenPoint();
        return {
            text: `G ${leftGames}:${rightGames} · ${gp ? "40:40★" : `${PADEL_POINTS[leftPts]}:${PADEL_POINTS[rightPts]}`}`,
            isGoldenPoint: gp
        };
    }

    function getControlHint(isGameRunning, isAiActive) {
        if (!isGameRunning) return "Padel 3D: 15-30-40 & Golden Point | Shift/B: Boast | C: Slice";
        if (isHumanServing(isAiActive)) {
            return `${serveFaults === 1 ? "2nd Serve" : "Serve"}: Move + Space/Click | Esc: Pause | R: Reset`;
        }
        if (phase === "serve" && isAiActive && server === "right") {
            return "AI Serving diagonally... Prepare your return!";
        }
        return isAiActive
            ? "W/S or ↑/↓ | Shift/B: Boast | C: Slice | Space: Pause"
            : "W/S & ↑/↓ | Shift/B: Boast | C: Slice | Space: Pause";
    }

    function setEnabled(nextEnabled) {
        const prevEnabled = enabled;
        enabled = Boolean(nextEnabled);
        animFrom = morphProgress;
        animTo = enabled ? 1 : 0;
        animStart = performance.now();
        animating = animFrom !== animTo;
        if (enabled && !prevEnabled) {
            dropInStart = performance.now();
            dropInLanded = false;
        }
        if (!enabled) {
            ripples.length = 0;
            fenceFlashes.clear();
            backWallGlows.clear();
            callout = null;
            clearRallyFlags();
        }
    }

    function isActive() {
        return enabled || animating || morphProgress > 0;
    }

    function isAnimating(isPaused = false) {
        const now = performance.now();
        const goldenMoving = goldenBlend !== (isGoldenPoint() ? 1 : 0);
        const dropActive = enabled && dropInStart > 0 && !dropInLanded && !reducedMotionQuery.matches;
        const calloutActive = !isPaused && callout !== null && (now - callout.bornAt < callout.duration);
        return animating || goldenMoving || dropActive || ripples.length > 0 || fenceFlashes.size > 0 || backWallGlows.size > 0 || calloutActive;
    }

    function screenToCourt(px, py, width, height) {
        const e = easeInOutCubic(morphProgress);
        if (e <= 0.001) return { x: px, y: py };
        updateCamera(cam, width, height, e);
        const sx = (px - cam.halfW) / cam.scale;
        const sy = (py - cam.centerY) / cam.scale;
        const ry = sy / cam.cosP;
        return {
            x: sx * cam.cosY + ry * cam.sinY + cam.halfW,
            y: -sx * cam.sinY + ry * cam.cosY + cam.halfH
        };
    }

    function render(ctx, state) {
        const now = performance.now();
        updateMorph(now);
        updateGoldenBlend(now);

        const {
            width, height, paddleWidth, paddleHeight,
            leftPaddleY, rightPaddleY, ball, colors,
            isGameRunning, isPaused, isAiActive, boastArmed, sliceArmed
        } = state;

        const e = easeInOutCubic(morphProgress);
        const wallGrow = morphProgress > 0.12
            ? Math.max(0, easeOutBack(clamp((morphProgress - 0.12) / 0.88, 0, 1)))
            : 0;

        updateCamera(cam, width, height, e);
        const theme = getThemeColors();
        const wallHeight = height * 0.22 * wallGrow;
        const fenceHeight = wallHeight * 0.78;
        const netHeight = height * 0.095 * wallGrow;
        const paddleH3D = height * 0.11 * wallGrow;
        const { leftX, rightX } = getPaddlePositions(width, paddleWidth);

        const settled = !animating && morphProgress === 1 && (goldenBlend === 0 || goldenBlend === 1);
        const leftTopFlash = getDecay(fenceFlashes, "left-top", FENCE_FLASH_MS, now);
        const rightTopFlash = getDecay(fenceFlashes, "right-top", FENCE_FLASH_MS, now);
        const leftBotFlash = getDecay(fenceFlashes, "left-bottom", FENCE_FLASH_MS, now);
        const rightBotFlash = getDecay(fenceFlashes, "right-bottom", FENCE_FLASH_MS, now);
        const rightGlassGlow = getDecay(backWallGlows, "right", GLASS_GLOW_MS, now);
        const leftGlassGlow = getDecay(backWallGlows, "left", GLASS_GLOW_MS, now);

        const canUseFarCache = settled && farLayer && leftTopFlash === 0 && rightTopFlash === 0 && rightGlassGlow === 0;
        const canUseNetCache = settled && netLayer;
        const canUseNearCache = settled && nearLayer && leftBotFlash === 0 && rightBotFlash === 0 && leftGlassGlow === 0;

        if (settled) {
            ensureStaticLayers(width, height, wallHeight, fenceHeight, netHeight, colors, theme);
        }

        // Drop-in intro yellow ball from the top-right corner
        let dropBallX = 0, dropBallY = 0, dropBallZ = 0, hasDropBall = false;
        if (enabled && dropInStart > 0 && !reducedMotionQuery.matches) {
            const dropAge = (now - dropInStart) / DROP_IN_MS;
            if (dropAge < 1) {
                const arcT = easeInOutCubic(dropAge);
                dropBallX = lerp(width * 0.95, width * 0.5, arcT);
                dropBallY = lerp(height * 0.04, height * 0.5, arcT);
                dropBallZ = (1 - dropAge * dropAge) * height * 0.52;
                hasDropBall = true;
            } else if (!dropInLanded) {
                dropInLanded = true;
                addRipple(width * 0.5, height * 0.5, 0.4, "floor", width * 0.02, width * 0.42, 520, "230,255,42", now);
                addRipple(width * 0.5, height * 0.5, 0.4, "floor", width * 0.01, width * 0.30, 460, "66,165,245", now);
            }
        }

        ctx.clearRect(0, 0, width, height);

        // 1 & 2. Far static layer (court floor + far side wall + far right back glass)
        if (canUseFarCache) {
            ctx.drawImage(farLayer.canvas, 0, 0);
        } else {
            drawCourtFloor(ctx, cam, width, height, e, theme);
            if (wallHeight > 0.5) {
                drawSteppedSideWall(ctx, cam, width, 0, wallHeight, fenceHeight, false, theme, leftTopFlash, rightTopFlash);
                drawWallSegment(ctx, cam, width, 0, width, height, wallHeight, {
                    fill: PALETTE.wallFarGlass, frameColor: theme.wallFrame, baseColor: theme.wallBase,
                    panels: 3, showSheen: true, baseKickHeight: wallHeight * 0.09, glassGlow: rightGlassGlow
                });
            }
        }

        // Dynamic target service box glow during serve phase
        if (isGameRunning && phase === "serve" && e > 0.35) {
            const { targetBox } = getServeGeometry(width, height);
            const pulse = 0.5 + 0.5 * Math.sin(now * 0.006);
            fillStrokeQuad3D(
                ctx, cam,
                targetBox.x0, targetBox.y0, 0.2,
                targetBox.x1, targetBox.y0, 0.2,
                targetBox.x1, targetBox.y1, 0.2,
                targetBox.x0, targetBox.y1, 0.2,
                `rgba(230,255,42,${(0.12 + 0.08 * pulse).toFixed(2)})`,
                `rgba(230,255,42,${(0.55 + 0.25 * pulse).toFixed(2)})`,
                1.6
            );
        }

        // 3. Display ball height
        let displayBallZ = 0;
        if (e > 0.01) {
            if (!isGameRunning) displayBallZ = height * 0.06 * e;
            else if (phase === "serve") displayBallZ = Math.abs(Math.sin(now * 0.0065)) * height * 0.075 * e;
            else displayBallZ = Math.max(0, ballZ) * e;
        }

        // 4. Ripples, serve aim guide, & ball floor shadow
        if (ripples.length > 0) drawRipples(ctx, cam, ripples, now);
        if (isGameRunning && isHumanServing(isAiActive) && e > 0.35) {
            const { angle, isRisky } = getServeAimAngle(ball, width, height);
            drawServeAimGuide(ctx, cam, ball, angle, width, isRisky);
        }
        drawBallShadow(ctx, cam, ball.x, ball.y, ball.radius, displayBallZ, e);

        // 5. Depth-sorted court entities around the center net
        const ballDepth = (ball.x - cam.halfW) * cam.sinY + (ball.y - cam.halfH) * cam.cosY;
        const ballOnFarHalf = ball.x > width * 0.5;
        const humanAccent = boastArmed ? "boast" : (sliceArmed ? "slice" : null);
        const rightAccent = !isAiActive ? humanAccent : null;
        const leftAccent = humanAccent;

        if (ballOnFarHalf) {
            const rightDepth = (rightX + paddleWidth * 0.5 - cam.halfW) * cam.sinY + (rightPaddleY + paddleHeight * 0.5 - cam.halfH) * cam.cosY;
            if (ballDepth < rightDepth) {
                drawBallAndTrail(ctx, ball, displayBallZ, e, colors, settled);
                drawPaddle3D(ctx, cam, rightX, rightPaddleY, paddleWidth, paddleHeight, paddleH3D, false, e, colors, rightAccent);
            } else {
                drawPaddle3D(ctx, cam, rightX, rightPaddleY, paddleWidth, paddleHeight, paddleH3D, false, e, colors, rightAccent);
                drawBallAndTrail(ctx, ball, displayBallZ, e, colors, settled);
            }
        } else {
            drawPaddle3D(ctx, cam, rightX, rightPaddleY, paddleWidth, paddleHeight, paddleH3D, false, e, colors, rightAccent);
        }

        // Center 3D Padel net
        if (canUseNetCache) {
            ctx.drawImage(netLayer.canvas, 0, 0);
        } else {
            drawNet3D(ctx, cam, width, height, netHeight, e, colors, theme);
        }

        if (!ballOnFarHalf) {
            const leftDepth = (leftX + paddleWidth * 0.5 - cam.halfW) * cam.sinY + (leftPaddleY + paddleHeight * 0.5 - cam.halfH) * cam.cosY;
            if (ballDepth < leftDepth) {
                drawBallAndTrail(ctx, ball, displayBallZ, e, colors, settled);
                drawPaddle3D(ctx, cam, leftX, leftPaddleY, paddleWidth, paddleHeight, paddleH3D, true, e, colors, leftAccent);
            } else {
                drawPaddle3D(ctx, cam, leftX, leftPaddleY, paddleWidth, paddleHeight, paddleH3D, true, e, colors, leftAccent);
                drawBallAndTrail(ctx, ball, displayBallZ, e, colors, settled);
            }
        } else {
            drawPaddle3D(ctx, cam, leftX, leftPaddleY, paddleWidth, paddleHeight, paddleH3D, true, e, colors, leftAccent);
        }

        if (hasDropBall) {
            drawBallShadow(ctx, cam, dropBallX, dropBallY, ball.radius, dropBallZ, 1);
            drawBallFast(ctx, dropBallX, dropBallY, ball.radius, dropBallZ, 1, colors, false);
        }

        // 6. Near translucent blue glass + fence enclosure
        if (canUseNearCache) {
            ctx.drawImage(nearLayer.canvas, 0, 0);
        } else if (wallHeight > 0.5) {
            drawWallSegment(ctx, cam, 0, 0, 0, height, wallHeight, {
                fill: PALETTE.wallNearGlass, frameColor: theme.wallFrame,
                panels: 3, showSheen: true, glassGlow: leftGlassGlow
            });
            drawSteppedSideWall(ctx, cam, width, height, wallHeight, fenceHeight, true, theme, leftBotFlash, rightBotFlash);
        }

        // 7. Persistent Golden Point badge at top of canvas while 40:40
        if (isGameRunning && isGoldenPoint() && !isPaused && e > 0.5) {
            drawBanner(ctx, width, height, "★ GOLDEN POINT ★", "", "#ffd54f", 0.78 + 0.22 * Math.sin(now * 0.008), 0.08);
        }

        // 8. Transient match callouts
        if (callout && !isPaused && e > 0.35) {
            const age = (now - callout.bornAt) / callout.duration;
            if (age >= 1) {
                callout = null;
            } else {
                drawBanner(ctx, width, height, callout.text, callout.subtext, callout.color, age > 0.7 ? (1 - age) / 0.3 : 1, 0.22);
            }
        }

        // 9. Pause overlay
        if (isPaused) {
            ctx.fillStyle = e > 0.5 ? "#e6ff2a" : colors.fg;
            ctx.strokeStyle = e > 0.5 ? "#0d3b6e" : colors.bg;
            ctx.lineWidth = 4;
            ctx.font = `${Math.max(14, (width / 25) | 0)}px "Press Start 2P", monospace`;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.strokeText("PAUSED", width * 0.5, height * 0.5);
            ctx.fillText("PAUSED", width * 0.5, height * 0.5);
        }
    }

    return {
        setEnabled,
        isActive,
        isAnimating,
        isGoldenPoint,
        isHumanServing,
        getPaddlePositions,
        resetMatch,
        syncMidRally,
        onResize,
        prepareServe,
        launchServe,
        updateServe,
        stepBallPhysics,
        canPaddleHit,
        applyPaddleHit,
        onBackWallHit,
        onSideWallHit,
        awardPoint,
        getScoreDisplay,
        getControlHint,
        screenToCourt,
        render
    };
}

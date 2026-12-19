/**
 * Physics Engine & HTML5 Canvas Renderer
 *
 * Implements delta-time physics, solid wall collisions, portal edge detection,
 * pointer-based click-and-flick interaction, and high-DPI Canvas rendering.
 */

export const BALL_RADIUS = 14;
export const MIN_LAUNCH_SPEED = 140;
export const MAX_LAUNCH_SPEED = 1300;
const TRAIL_LENGTH = 12;

export function createBallId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ball-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export class PhysicsEngine {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} container
   */
  constructor(canvas, container) {
    this.canvas = canvas;
    this.container = container;
    this.ctx = canvas.getContext('2d');

    this.width = 600;
    this.height = 400;
    this.dpr = window.devicePixelRatio || 1;

    this.ball = {
      id: createBallId(),
      x: 150,
      y: 150,
      radius: BALL_RADIUS,
      vx: 300,
      vy: 180,
      active: false,
      angle: Math.atan2(180, 300)
    };

    // Preallocated trail buffer to avoid per-frame allocations
    this.trail = Array.from({ length: TRAIL_LENGTH }, () => ({ x: 0, y: 0, active: false }));
    this.trailIndex = 0;
    this.trailTick = 0;

    this.portals = {
      left: { active: false, startY: 0, endY: 0 },
      right: { active: false, startY: 0, endY: 0 }
    };

    this.paused = false;
    this.defaultSpeed = 420;
    this.rafId = null;
    this.previousTime = 0;

    // Pointer drag-and-flick state
    this.isDragging = false;
    this.dragPointerId = null;
    this.dragX = 0;
    this.dragY = 0;

    // Callbacks
    this.onPortalCrossing = null;
    this.onFirstInteraction = null;
    this.onResize = null;

    this.resizeObserver = null;
    this.boundLoop = this.loop.bind(this);
    this.boundPointerDown = this.handlePointerDown.bind(this);
    this.boundPointerMove = this.handlePointerMove.bind(this);
    this.boundPointerUp = this.handlePointerUp.bind(this);
    this.boundVisibilityChange = this.handleVisibilityChange.bind(this);
  }

  initialize() {
    this.updateCanvasSize();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.updateCanvasSize());
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener('resize', () => this.updateCanvasSize());
    }

    this.canvas.addEventListener('pointerdown', this.boundPointerDown);
    this.canvas.addEventListener('pointermove', this.boundPointerMove);
    this.canvas.addEventListener('pointerup', this.boundPointerUp);
    this.canvas.addEventListener('pointercancel', this.boundPointerUp);
    document.addEventListener('visibilitychange', this.boundVisibilityChange);

    this.previousTime = performance.now();
    this.rafId = requestAnimationFrame(this.boundLoop);
  }

  updateCanvasSize() {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(200, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    this.width = w;
    this.height = h;
    this.dpr = dpr;

    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (this.ball.active) {
      this.ball.x = Math.max(this.ball.radius, Math.min(w - this.ball.radius, this.ball.x));
      this.ball.y = Math.max(this.ball.radius, Math.min(h - this.ball.radius, this.ball.y));
    }

    this.onResize?.();
  }

  handleVisibilityChange() {
    if (!document.hidden) {
      this.previousTime = performance.now();
    }
  }

  setPortals(leftPortal, rightPortal) {
    this.portals.left.active = Boolean(leftPortal?.active);
    this.portals.left.startY = leftPortal?.startY ?? 0;
    this.portals.left.endY = leftPortal?.endY ?? this.height;

    this.portals.right.active = Boolean(rightPortal?.active);
    this.portals.right.startY = rightPortal?.startY ?? 0;
    this.portals.right.endY = rightPortal?.endY ?? this.height;
  }

  setDefaultSpeed(speed) {
    this.defaultSpeed = speed;
  }

  togglePause() {
    this.paused = !this.paused;
    this.previousTime = performance.now();
    return this.paused;
  }

  spawnBall(speed = this.defaultSpeed) {
    const angle = (Math.random() > 0.5 ? 0 : Math.PI) + (Math.random() * 0.7 - 0.35);
    this.ball.id = createBallId();
    this.ball.x = this.width * 0.5;
    this.ball.y = this.height * 0.5;
    this.ball.radius = BALL_RADIUS;
    this.ball.vx = Math.cos(angle) * speed;
    this.ball.vy = Math.sin(angle) * speed;
    this.ball.angle = angle;
    this.ball.active = true;
    this.isDragging = false;
    this.clearTrail();
  }

  resetBall(speed = this.defaultSpeed) {
    this.spawnBall(speed);
  }

  deactivateBall() {
    this.ball.active = false;
    this.isDragging = false;
    this.clearTrail();
  }

  activateReceivedBall(incomingBall) {
    this.ball.id = incomingBall.id;
    this.ball.x = Math.max(BALL_RADIUS, Math.min(this.width - BALL_RADIUS, incomingBall.x));
    this.ball.y = Math.max(BALL_RADIUS, Math.min(this.height - BALL_RADIUS, incomingBall.y));
    this.ball.radius = incomingBall.radius || BALL_RADIUS;
    this.ball.vx = incomingBall.vx;
    this.ball.vy = incomingBall.vy;
    this.ball.angle = incomingBall.angle ?? Math.atan2(incomingBall.vy, incomingBall.vx);
    this.ball.active = true;
    this.isDragging = false;
    this.clearTrail();
  }

  clearTrail() {
    for (let i = 0; i < TRAIL_LENGTH; i++) {
      this.trail[i].active = false;
    }
  }

  loop(currentTime) {
    const rawDelta = (currentTime - this.previousTime) / 1000;
    this.previousTime = currentTime;

    // Clamp deltaTime to avoid huge jumps after tab suspension
    const deltaTime = Math.min(Math.max(rawDelta, 0), 0.05);

    if (!this.paused && this.ball.active && !this.isDragging) {
      this.updatePhysics(deltaTime);
    }

    this.renderFrame(currentTime);
    this.rafId = requestAnimationFrame(this.boundLoop);
  }

  updatePhysics(deltaTime) {
    const ball = this.ball;
    ball.x += ball.vx * deltaTime;
    ball.y += ball.vy * deltaTime;

    if (ball.vx !== 0 || ball.vy !== 0) {
      ball.angle = Math.atan2(ball.vy, ball.vx);
    }

    this.trailTick++;
    if (this.trailTick % 2 === 0) {
      this.trail[this.trailIndex].x = ball.x;
      this.trail[this.trailIndex].y = ball.y;
      this.trail[this.trailIndex].active = true;
      this.trailIndex = (this.trailIndex + 1) % TRAIL_LENGTH;
    }

    this.handleBallCollision();
  }

  isWithinPortalSpan(portal, ball) {
    if (!portal || !portal.active) return false;
    return ball.y >= portal.startY && ball.y <= portal.endY;
  }

  handleBallCollision() {
    const ball = this.ball;

    // Top and bottom solid boundaries
    if (ball.y - ball.radius <= 0) {
      ball.y = ball.radius;
      ball.vy = Math.abs(ball.vy);
    } else if (ball.y + ball.radius >= this.height) {
      ball.y = this.height - ball.radius;
      ball.vy = -Math.abs(ball.vy);
    }

    // Left boundary (portal within vertical overlap span, otherwise solid wall)
    if (ball.x - ball.radius <= 0 && ball.vx < 0) {
      if (this.isWithinPortalSpan(this.portals.left, ball) && this.onPortalCrossing) {
        const handedOff = this.onPortalCrossing('left', ball);
        if (handedOff) return;
      }
      ball.x = ball.radius;
      ball.vx = Math.abs(ball.vx);
    }

    // Right boundary (portal within vertical overlap span, otherwise solid wall)
    if (ball.x + ball.radius >= this.width && ball.vx > 0) {
      if (this.isWithinPortalSpan(this.portals.right, ball) && this.onPortalCrossing) {
        const handedOff = this.onPortalCrossing('right', ball);
        if (handedOff) return;
      }
      ball.x = this.width - ball.radius;
      ball.vx = -Math.abs(ball.vx);
    }
  }

  getCanvasPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
  }

  handlePointerDown(event) {
    if (!this.ball.active) return;

    const pt = this.getCanvasPoint(event);
    const dist = Math.hypot(pt.x - this.ball.x, pt.y - this.ball.y);
    if (dist <= this.ball.radius + 18) {
      this.isDragging = true;
      this.dragPointerId = event.pointerId;
      this.dragX = pt.x;
      this.dragY = pt.y;
      this.ball.vx = 0;
      this.ball.vy = 0;
      this.clearTrail();

      if (this.canvas.setPointerCapture) {
        try {
          this.canvas.setPointerCapture(event.pointerId);
        } catch (_) {
          // Ignore if pointer capture is unavailable
        }
      }
      this.onFirstInteraction?.();
    }
  }

  handlePointerMove(event) {
    if (!this.isDragging || event.pointerId !== this.dragPointerId) return;
    const pt = this.getCanvasPoint(event);
    this.dragX = Math.max(0, Math.min(this.width, pt.x));
    this.dragY = Math.max(0, Math.min(this.height, pt.y));
  }

  handlePointerUp(event) {
    if (!this.isDragging || event.pointerId !== this.dragPointerId) return;

    const pt = this.getCanvasPoint(event);
    this.dragX = Math.max(0, Math.min(this.width, pt.x));
    this.dragY = Math.max(0, Math.min(this.height, pt.y));

    const dx = this.dragX - this.ball.x;
    const dy = this.dragY - this.ball.y;
    const dist = Math.hypot(dx, dy);

    if (dist >= 6) {
      const speed = Math.min(MAX_LAUNCH_SPEED, Math.max(MIN_LAUNCH_SPEED, dist * 4.5));
      this.ball.vx = (dx / dist) * speed;
      this.ball.vy = (dy / dist) * speed;
      this.ball.angle = Math.atan2(this.ball.vy, this.ball.vx);
    }

    if (this.canvas.releasePointerCapture) {
      try {
        this.canvas.releasePointerCapture(event.pointerId);
      } catch (_) {
        // Ignore
      }
    }

    this.isDragging = false;
    this.dragPointerId = null;
  }

  renderFrame(timestamp) {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    ctx.clearRect(0, 0, w, h);

    // Subtle lab grid
    ctx.strokeStyle = 'rgba(23, 23, 23, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 24; x < w; x += 24) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 24; y < h; y += 24) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Portal or solid wall indicators
    this.renderBoundary(ctx, 'left', this.portals.left, timestamp);
    this.renderBoundary(ctx, 'right', this.portals.right, timestamp);

    if (!this.ball.active) {
      this.renderEmptyState(ctx, w, h);
      return;
    }

    // Motion trail
    for (let i = 0; i < TRAIL_LENGTH; i++) {
      const idx = (this.trailIndex + i) % TRAIL_LENGTH;
      const point = this.trail[idx];
      if (!point.active) continue;
      const alpha = ((i + 1) / TRAIL_LENGTH) * 0.22;
      const r = this.ball.radius * (0.35 + (i / TRAIL_LENGTH) * 0.45);
      ctx.fillStyle = `rgba(255, 81, 47, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Drag launch vector arrow
    if (this.isDragging) {
      this.renderDragVector(ctx);
    }

    // Ball body with dimensional gradient
    const { x, y, radius } = this.ball;
    const grad = ctx.createRadialGradient(
      x - radius * 0.35,
      y - radius * 0.35,
      radius * 0.15,
      x,
      y,
      radius
    );
    grad.addColorStop(0, '#FF9E6D');
    grad.addColorStop(0.55, '#FF512F');
    grad.addColorStop(1, '#B82914');

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Crisp dark outline
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#171717';
    ctx.stroke();

    // Specular highlight
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.beginPath();
    ctx.arc(x - radius * 0.34, y - radius * 0.34, radius * 0.24, 0, Math.PI * 2);
    ctx.fill();
  }

  renderBoundary(ctx, side, portal, timestamp) {
    const x = side === 'left' ? 0 : this.width;
    const dir = side === 'left' ? 1 : -1;

    if (!portal.active) {
      ctx.fillStyle = '#171717';
      ctx.fillRect(side === 'left' ? 0 : this.width - 4, 0, 4, this.height);
      return;
    }

    const pulse = 0.65 + 0.35 * Math.sin(timestamp * 0.005);
    const startY = Math.max(0, portal.startY);
    const endY = Math.min(this.height, portal.endY);
    const spanH = Math.max(20, endY - startY);

    // Outer glow gradient into canvas
    const grad = ctx.createLinearGradient(x, 0, x + dir * 28, 0);
    grad.addColorStop(0, `rgba(40, 87, 245, ${(0.55 * pulse).toFixed(3)})`);
    grad.addColorStop(0.45, `rgba(183, 245, 42, ${(0.28 * pulse).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(183, 245, 42, 0)');

    ctx.fillStyle = grad;
    ctx.fillRect(side === 'left' ? 0 : this.width - 28, startY, 28, spanH);

    // Crisp neon portal bar
    ctx.fillStyle = '#B7F52A';
    ctx.fillRect(side === 'left' ? 0 : this.width - 6, startY, 6, spanH);

    ctx.strokeStyle = '#2857F5';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(side === 'left' ? 6 : this.width - 6, startY);
    ctx.lineTo(side === 'left' ? 6 : this.width - 6, endY);
    ctx.stroke();
  }

  renderDragVector(ctx) {
    const dx = this.dragX - this.ball.x;
    const dy = this.dragY - this.ball.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) return;

    const speed = Math.round(Math.min(MAX_LAUNCH_SPEED, Math.max(MIN_LAUNCH_SPEED, dist * 4.5)));

    ctx.save();
    ctx.strokeStyle = '#2857F5';
    ctx.lineWidth = 3;
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    ctx.moveTo(this.ball.x, this.ball.y);
    ctx.lineTo(this.dragX, this.dragY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead
    const angle = Math.atan2(dy, dx);
    const headLen = 11;
    ctx.fillStyle = '#2857F5';
    ctx.beginPath();
    ctx.moveTo(this.dragX, this.dragY);
    ctx.lineTo(
      this.dragX - headLen * Math.cos(angle - Math.PI / 6),
      this.dragY - headLen * Math.sin(angle - Math.PI / 6)
    );
    ctx.lineTo(
      this.dragX - headLen * Math.cos(angle + Math.PI / 6),
      this.dragY - headLen * Math.sin(angle + Math.PI / 6)
    );
    ctx.closePath();
    ctx.fill();

    // Speed tag near pointer
    ctx.font = '700 11px "JetBrains Mono", monospace';
    ctx.fillStyle = '#171717';
    ctx.fillText(`${speed} px/s`, this.dragX + 10, this.dragY - 8);
    ctx.restore();
  }

  renderEmptyState(ctx, w, h) {
    ctx.save();
    ctx.font = '700 12px "JetBrains Mono", monospace';
    ctx.fillStyle = '#777777';
    ctx.textAlign = 'center';
    ctx.fillText('BALL IN PEER WINDOW — OR CLICK SPAWN BALL', w / 2, h / 2);
    ctx.restore();
  }

  cleanup() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    this.canvas.removeEventListener('pointerdown', this.boundPointerDown);
    this.canvas.removeEventListener('pointermove', this.boundPointerMove);
    this.canvas.removeEventListener('pointerup', this.boundPointerUp);
    this.canvas.removeEventListener('pointercancel', this.boundPointerUp);
    document.removeEventListener('visibilitychange', this.boundVisibilityChange);
  }
}

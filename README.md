# PORTALTAB (2-Window Edition) — Cross-Window Physics Handoff

A zero-dependency, retro-OS-inspired **Cross-Window Physics Lab** built with HTML5 Canvas, CSS3, and Vanilla ES6+ JavaScript. Open the same URL in two separate browser windows, place them side by side, and flick the ball through the glowing shared portal edge from one window into the other.

---

## A. Project Overview

**PORTALTAB** demonstrates real-time inter-window state synchronization and continuous physics simulation across independent browser windows without a backend server.

- **What it does:** Each window runs an independent delta-time 2D physics simulation on an HTML5 Canvas. When two windows are positioned side by side, their shared boundary becomes an active portal. Launching the ball into that edge transfers the ball's exact identity, velocity, angle, and desktop-aligned vertical position into the neighboring window.
- **Role of `BroadcastChannel`:** Enables low-latency, same-origin peer discovery (`HELLO`), periodic liveness heartbeats (`HEARTBEAT`), coordinated spawn/reset, and transactional ball handoffs (`HANDOFF_REQUEST` / `HANDOFF_ACCEPTED` / `HANDOFF_COMMITTED`) on channel `'portaltab-sync'`.
- **Role of Window Geometry APIs:** Uses `window.screenX`, `window.screenY`, `window.innerWidth`, `window.innerHeight`, `window.outerWidth`, and `window.outerHeight` (plus `canvas.getBoundingClientRect()`) to map local canvas coordinates into a shared desktop coordinate space.
- **Role of `requestAnimationFrame`:** Drives a smooth, high-DPI, delta-time-clamped animation loop with solid wall collisions and pointer-based click-and-flick physics.

---

## B. Features

- **Automatic Peer Discovery:** Each window generates a unique `crypto.randomUUID()` on startup and automatically discovers peers on `BroadcastChannel('portaltab-sync')`.
- **Window Geometry & Adjacency Detection:** Polls window position and size, computes browser chrome offsets, and activates `LEFT` / `RIGHT` portals only when two windows are side by side within tolerance (`60px`) and vertically overlapping (`>= 80px`).
- **Desktop-Aligned Vertical Coordinate Mapping:** Preserves the ball's physical screen Y position even when Window A and Window B are vertically offset.
- **Transactional Ball Handoff:** Lock-protected handoff state machine (`IDLE` -> `PREPARING` -> `SENT` -> `ACKNOWLEDGED` -> `COMMITTED` / `FAILED`) with duplicate ID rejection and `350ms` acknowledgement timeout recovery.
- **Heartbeat & Disconnect Watchdog:** Broadcasts `HEARTBEAT` every `500ms`; marks a peer `DISCONNECTED` after `1500ms` of silence (or immediately on `GOODBYE`), restoring solid walls within ~1.5 seconds.
- **Click-and-Flick Pointer Interaction:** Grab the ball with mouse or touch, drag to aim with a live directional vector and speed readout, and release to launch.
- **Coordinated Controls:** `SPAWN BALL`, `RESET BALL`, `PAUSE / RESUME`, and launch speed slider (`150–1000 px/s`).

---

## C. Technologies Used

- **HTML5** & **Canvas API** (high-DPI `devicePixelRatio` scaling + `ResizeObserver`)
- **CSS3** (CSS custom properties, retro OS panel chrome, zero-framework layout)
- **Vanilla JavaScript (ES6+ Modules)** (`js/main.js`, `js/physics.js`, `js/communication.js`, `js/geometry.js`, `js/handoff.js`, `js/ui.js`)
- **BroadcastChannel API** (`'portaltab-sync'`)
- **Window Geometry APIs** (`screenX`, `screenY`, `innerWidth`, `innerHeight`, `outerWidth`, `outerHeight`)
- **`requestAnimationFrame()`** & **`performance.now()`**
- **`crypto.randomUUID()`**
- **Page Visibility API** (`visibilitychange`) & **Pointer Events API**

---

## D. Installation and Execution

> **Important:** `BroadcastChannel` requires a proper HTTP/HTTPS origin (do not open `index.html` directly via `file://`). Both windows must use the exact same origin.

1. Open a terminal in the project directory:
   ```bash
   cd "PORTALTAB"
   ```
2. Start a lightweight local HTTP server:
   ```bash
   python -m http.server 8000
   ```
3. Open **Window A** in Chrome/Edge/Firefox:
   ```
   http://localhost:8000
   ```
4. Open **Window B** as a **separate browser window** (not just a tab in the same window) at the same URL:
   ```
   http://localhost:8000
   ```
5. Place Window A and Window B side by side on your desktop.
6. Wait `< 1 second` for automatic peer discovery and confirm the shared edge glows neon green/blue (`PORTAL ACTIVE`).
7. Drag and flick the ball toward the glowing edge.

---

## E. Architecture Explanation

- **Peer Discovery & Registry (`js/communication.js`):** `PeerCommunication` opens `new BroadcastChannel('portaltab-sync')`, sends an immediate `HELLO` packet, and maintains a `Map<peerId, PeerRecord>` storing `bounds`, `hasBall`, `lastSeen`, and `status`. Self-originated messages (`msg.senderId === this.windowId`) are ignored.
- **Window Geometry & Coordinate Conversion (`js/geometry.js`):** `getWindowBounds()` approximates browser chrome offsets (`outerWidth - innerWidth`, `outerHeight - innerHeight`) and records the canvas's `getBoundingClientRect()` offsets (`canvasLeft`, `canvasTop`, `canvasWidth`, `canvasHeight`). `calculateWindowAdjacency()` detects `left`/`right` neighbors, and `calculatePortalAlignment()` computes the overlapping vertical span for rendering the glowing portal.
- **Physics & Input (`js/physics.js`):** `PhysicsEngine` runs a `requestAnimationFrame` loop with `deltaTime` clamped to `0.05s` (preventing tab-switch jumps) and a preallocated 12-slot trail buffer. `handleBallCollision()` validates vertical portal overlap via `isWithinPortalSpan(portal, ball)` so balls outside `[startY, endY]` bounce off solid walls. Pointer Events (`pointerdown`, `pointermove`, `pointerup`) handle click-and-flick aiming.
- **Deterministic Ownership & Two-Phase Handoff (`js/main.js`, `js/handoff.js`):** Only one window owns the active ball at any time. On startup, `reconcileInitialOwnership()` compares `(authoritative, startedAt, windowId)` so simultaneous or late-opening windows yield duplicate initial balls. Transfers use a Two-Phase Commit protocol (`HANDOFF_REQUEST` -> `HANDOFF_PREPARED` -> `HANDOFF_COMMITTED` / `HANDOFF_ABORTED`) with `transferLock`, `reservedHandoffs`, and `processedHandoffs` deduplication (`10s` TTL).
- **Heartbeat & Cleanup (`js/communication.js`, `js/main.js`):** `HEARTBEAT` fires every `500ms`; a `250ms` watchdog marks peers `DISCONNECTED` after `1500ms`. On `pagehide` / `beforeunload`, `cleanupApplication()` clears intervals, cancels `requestAnimationFrame`, sends `GOODBYE`, and closes the `BroadcastChannel`.

---

## F. Mandatory Technical Question 01

> **Question:** *"What exact values are you sending over BroadcastChannel when the ball crosses over? If Window B is placed slightly lower than Window A on my screen, show me where you adjust the ball's y position so it lines up."*

### Exact Payload Sent Over `BroadcastChannel`

In `initiateBallHandoff()` (`js/handoff.js`), `this.comm.send('HANDOFF_REQUEST', ...)` posts the following message object over `BroadcastChannel('portaltab-sync')`:

```javascript
{
  type: "HANDOFF_REQUEST",
  messageId: createMessageId(),   // unique message UUID
  senderId: this.windowId,        // source window UUID
  timestamp: Date.now(),          // epoch ms
  handoffId: handoffId,           // unique transfer transaction UUID
  receiverId: peer.id,            // destination window UUID
  direction: direction,           // 'left' | 'right'
  ball: {
    id: ball.id,                  // preserved ball UUID
    x: destPos.x,                 // destination canvas X (just inside entry edge)
    y: destPos.y,                 // desktop-aligned destination canvas Y
    radius: ball.radius,          // 14 px
    vx: ball.vx,                  // preserved horizontal velocity (px/s)
    vy: ball.vy,                  // preserved vertical velocity (px/s)
    angle: ball.angle             // preserved heading angle (radians)
  }
}
```

### Vertical Alignment Calculation

When Window B is placed lower than Window A on the desktop, `peerBounds.y` (Window B's viewport top) is greater than `sourceBounds.y` (Window A's viewport top). The conversion in `mapBallCoordinatesForHandoff()` (`js/geometry.js`) converts the ball's local canvas `y` into shared desktop screen coordinates and then subtracts Window B's canvas top:

```javascript
// js/geometry.js
export function mapBallCoordinatesForHandoff(ball, sourceBounds, destBounds, direction) {
  const desktopBallY = sourceBounds.y + sourceBounds.canvasTop + ball.y;
  const destCanvasTop = destBounds.y + destBounds.canvasTop;
  const rawDestY = desktopBallY - destCanvasTop;

  const minDestY = ball.radius;
  const maxDestY = Math.max(ball.radius, destBounds.canvasHeight - ball.radius);
  const clampedDestY = Math.max(minDestY, Math.min(maxDestY, rawDestY));

  const destX = direction === 'right'
    ? ball.radius + 2
    : Math.max(ball.radius + 2, destBounds.canvasWidth - ball.radius - 2);

  return {
    x: destX,
    y: clampedDestY,
    rawY: rawDestY,
    desktopY: desktopBallY
  };
}
```

For example, if Window A's canvas top is at desktop `y = 180` and the ball hits the right portal at `ball.y = 240`, then `desktopBallY = 420`. If Window B is `100px` lower (`destCanvasTop = 280`), `rawDestY = 420 - 280 = 140`, so the ball enters Window B `100px` higher in its local canvas and lines up visually across the bezel.

---

## G. Mandatory Technical Question 02

> **Question:** *"Walk me through the exact frame where the ball hits the portal edge. How do you stop the first window from sending multiple handoff messages and spawning duplicate balls?"*

1. **Boundary & Vertical Span Detection (`handleBallCollision()` & `isWithinPortalSpan()` in `js/physics.js`):**
   On the frame where `ball.x + ball.radius >= this.width && ball.vx > 0` (right edge) or `ball.x - ball.radius <= 0 && ball.vx < 0` (left edge), `handleBallCollision()` calls `this.isWithinPortalSpan(portal, ball)` to verify `portal.active && ball.y >= portal.startY && ball.y <= portal.endY`. If outside the overlap span, it bounces as a solid wall; if inside, it invokes `this.onPortalCrossing(side, ball)`.
2. **Transfer Lock & Phase-1 Prepare (`initiateBallHandoff()` in `js/handoff.js`):**
   `initiateBallHandoff()` immediately checks `if (this.state !== HandoffState.IDLE || this.transferLock) return false;`. On the crossing frame, it sets `this.state = HandoffState.PREPARING` and `this.transferLock = true`, saves `pendingSnapshot`, and calls `this.physics.deactivateBall()` before sending `HANDOFF_REQUEST`, so subsequent frames in the source window cannot advance or re-trigger the ball.
3. **Destination Reservation Without Premature Activation (`receiveBallHandoff()` in `js/handoff.js`):**
   The receiving window checks `msg.receiverId === this.windowId`, verifies the peer is `CONNECTED` and the portal is active, and rejects any `handoffId` already in `processedHandoffs` or `reservedHandoffs` (`HANDOFF_REJECTED` / `DUPLICATE_HANDOFF`). Instead of activating the ball immediately, it stores the validated ball in `reservedHandoffs` (with a `1000ms` expiry) and replies with `HANDOFF_PREPARED`.
4. **Phase-2 Commit & Activation (`handleHandoffPrepared()` & `handleHandoffCommitted()` in `js/handoff.js`):**
   When `HANDOFF_PREPARED` matches `this.activeHandoffId` while `state === HandoffState.SENT`, the source clears its `350ms` timeout timer, sends `HANDOFF_COMMITTED`, increments `handoffCount`, clears `pendingSnapshot`, and releases `transferLock` back to `IDLE`. Only upon receiving `HANDOFF_COMMITTED` does the destination move the entry from `reservedHandoffs` to `processedHandoffs` and call `this.physics.activateReceivedBall(reserved.ball)`.
5. **Timeout & Abort Safety (`handleHandoffTimeout()` & `handleHandoffAborted()`):**
   If `HANDOFF_PREPARED` does not arrive within `350ms`, the source sends `HANDOFF_ABORTED` (telling the destination to discard its unactivated reservation) and calls `recoverLocalBall()` to restore the ball bounced back inside the wall. Any late `HANDOFF_PREPARED` is ignored because `activeHandoffId` is already cleared, guaranteeing zero duplicate balls.

---

## H. Screenshots

### Checkpoint 1 — Main Interface & Controls
![PORTALTAB Main Interface](screenshots/01-main-interface.png)

![Ball Controls and Drag-and-Flick Vector](screenshots/07-ball-controls.png)

### Checkpoint 2 — Two-Window Peer Discovery, Active Portal & Ball Handoff
![Window A Connected](screenshots/02-window-a-connected.png)

![Window B Connected](screenshots/03-window-b-connected.png)

![Active Portal Side-by-Side](screenshots/04-active-portal.png)

![Ball Handoff into Window B](screenshots/05-ball-handoff.png)

![Peer Disconnected — Solid Walls Restored](screenshots/06-peer-disconnected.png)

---

## I. Deployment Instructions (Vercel Ready)

The repository includes [`vercel.json`](vercel.json) configured for zero-build static deployment (`framework: null`, `outputDirectory: "."`).

### Option 1: Deploy via Vercel CLI
1. Install Vercel CLI (if not already installed):
   ```bash
   npm install -g vercel
   ```
2. From the project root, run:
   ```bash
   vercel --prod
   ```
3. Accept the default project settings (no build command needed).

### Option 2: Deploy via Vercel Dashboard
1. Push this repository to GitHub/GitLab/Bitbucket (or import the folder).
2. In the Vercel Dashboard, click **Add New Project** and import the repository.
3. Keep **Framework Preset** as `Other`, **Build Command** empty, and **Output Directory** as `.`.
4. Click **Deploy**.

**Note:** Both browser windows must be opened on the **exact same deployed origin** (same `https://*.vercel.app` URL) for `BroadcastChannel('portaltab-sync')` to communicate.

---

## J. Known Limitations

- **Window Geometry & Chrome Offsets:** Browsers do not expose exact OS titlebar/tab-strip/border pixel insets directly. `outerWidth - innerWidth` and `outerHeight - innerHeight` provide a reliable approximation on desktop Chrome/Edge, though OS window shadows or non-standard zoom levels can introduce minor pixel offsets.
- **No Native Window-Move Event:** Browsers do not fire a universal `move` event when a user drags a window across the desktop, so PORTALTAB polls `getWindowBounds()` every `200ms` to detect window repositioning.
- **Background Tab Throttling:** Browsers throttle `requestAnimationFrame` and `setInterval` in hidden/minimized tabs. PORTALTAB clamps `deltaTime` to `0.05s` and resets timestamps on `visibilitychange` to prevent physics tunneling.
- **Same-Origin Requirement:** `BroadcastChannel` only works across windows sharing the exact same origin (`http://localhost:8000` in both windows).
- **Physical Multi-Window Testing:** Automated headless browser checks verified single-window rendering, controls, pointer drag-and-flick, and zero console errors; physical side-by-side two-window desktop positioning should be verified manually with two desktop browser windows.

---

## Testing Checklist

- **Verified (Single-Window & Two-Window Side-by-Side Chrome CDP Tests on `http://localhost:8000`):**
  - Single-window load with `0` console errors and `0` failed network requests.
  - Dynamic HUD telemetry (`WINDOW ID`, `POSITION`, `VIEWPORT`, `BALL VELOCITY`).
  - `PAUSE` / `RESUME`, `RESET BALL`, and `SPAWN BALL` controls.
  - Pointer drag-and-flick on the Canvas with live launch vector and speed readout.
  - Two-window automatic peer discovery (`BroadcastChannel('portaltab-sync')`) and `PORTAL ACTIVE` activation (`RIGHT: PORTAL` on Window A, `LEFT: PORTAL` on Window B).
  - Real horizontal ball handoff between Window A and Window B (`HANDOFF_OCCURRED: true`, `OWNER: PEER` / `OWNER: LOCAL`, `0` console exceptions).
  - Heartbeat disconnect detection after closing Window B (`PEER STATUS: DISCONNECTED`, solid walls restored).

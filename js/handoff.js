/**
 * Cross-Window Two-Phase Commit (2PC) Handoff Protocol & Ownership State Machine
 *
 * Phase 1 (Prepare): Source deactivates local ball, locks transfer, and sends HANDOFF_REQUEST.
 *   Destination validates & reserves the ball in `reservedHandoffs` without activating it,
 *   then replies with HANDOFF_PREPARED.
 * Phase 2 (Commit): Source clears its timeout, sends HANDOFF_COMMITTED, and releases lock.
 *   Destination activates the reserved ball only upon receiving HANDOFF_COMMITTED.
 *
 * If Source times out before HANDOFF_PREPARED arrives, it sends HANDOFF_ABORTED and
 * safely recovers the ball locally, guaranteeing zero duplicate or lost balls.
 */

import { createMessageId } from './communication.js';
import { mapBallCoordinatesForHandoff } from './geometry.js';

export const HandoffState = {
  IDLE: 'IDLE',
  PREPARING: 'PREPARING',
  SENT: 'SENT',
  PREPARED: 'PREPARED',
  COMMITTED: 'COMMITTED',
  FAILED: 'FAILED'
};

const HANDOFF_TIMEOUT_MS = 350;
const RESERVATION_TTL_MS = 1000;
const DEDUP_TTL_MS = 10000;

export class HandoffManager {
  /**
   * @param {string} windowId
   * @param {import('./communication.js').PeerCommunication} comm
   * @param {import('./physics.js').PhysicsEngine} physics
   */
  constructor(windowId, comm, physics) {
    this.windowId = windowId;
    this.comm = comm;
    this.physics = physics;

    this.state = HandoffState.IDLE;
    this.transferLock = false;
    this.activeHandoffId = null;
    this.pendingSnapshot = null;
    this.pendingDirection = null;
    this.timeoutTimer = null;

    this.reservedHandoffs = new Map();
    this.processedHandoffs = new Map();
    this.handoffCount = 0;
    this.lastSpawnTimestamp = 0;

    this.isPortalActiveForPeer = () => false;
    this.onOwnershipAuthoritative = () => {};
    this.onLog = () => {};
    this.onStateChange = () => {};
  }

  initialize() {
    this.comm.on('HANDOFF_REQUEST', (msg) => this.receiveBallHandoff(msg));
    this.comm.on('HANDOFF_PREPARED', (msg) => this.handleHandoffPrepared(msg));
    this.comm.on('HANDOFF_COMMITTED', (msg) => this.handleHandoffCommitted(msg));
    this.comm.on('HANDOFF_ABORTED', (msg) => this.handleHandoffAborted(msg));
    this.comm.on('HANDOFF_REJECTED', (msg) => this.handleRejectedHandoff(msg));
    this.comm.on('SPAWN_REQUEST', (msg) => this.handleRemoteSpawn(msg));
    this.comm.on('RESET_REQUEST', (msg) => this.handleRemoteSpawn(msg));
  }

  /**
   * Phase 1 (Source): Reserves transfer lock, deactivates local ball, sends HANDOFF_REQUEST.
   *
   * @param {'left'|'right'} direction
   * @param {object} ball
   * @param {object} peer
   * @param {object} localBounds
   * @returns {boolean}
   */
  initiateBallHandoff(direction, ball, peer, localBounds) {
    if (this.state !== HandoffState.IDLE || this.transferLock) {
      return false;
    }
    if (!peer || peer.status !== 'CONNECTED' || !peer.bounds) {
      return false;
    }

    this.state = HandoffState.PREPARING;
    this.transferLock = true;

    const handoffId = createMessageId();
    const destPos = mapBallCoordinatesForHandoff(ball, localBounds, peer.bounds, direction);

    this.pendingSnapshot = {
      id: ball.id,
      x: ball.x,
      y: ball.y,
      radius: ball.radius,
      vx: ball.vx,
      vy: ball.vy,
      angle: ball.angle
    };
    this.pendingDirection = direction;
    this.activeHandoffId = handoffId;

    // Immediately deactivate local ball so no further frames advance or re-trigger it
    this.physics.deactivateBall();
    this.state = HandoffState.SENT;

    this.comm.send('HANDOFF_REQUEST', {
      handoffId,
      receiverId: peer.id,
      direction,
      ball: {
        id: ball.id,
        x: destPos.x,
        y: destPos.y,
        radius: ball.radius,
        vx: ball.vx,
        vy: ball.vy,
        angle: ball.angle
      }
    });

    this.clearTimeoutTimer();
    this.timeoutTimer = window.setTimeout(() => {
      this.handleHandoffTimeout(handoffId);
    }, HANDOFF_TIMEOUT_MS);

    this.onLog(`Handoff prepare sent -> ${peer.id.slice(0, 8)} (${direction.toUpperCase()})`);
    this.onStateChange();
    return true;
  }

  /**
   * Phase 1 (Destination): Validates and reserves incoming ball without activating it yet.
   * @param {object} msg
   */
  receiveBallHandoff(msg) {
    if (msg.receiverId !== this.windowId) return;

    this.pruneProcessedHandoffs();

    if (
      !msg.handoffId ||
      this.processedHandoffs.has(msg.handoffId) ||
      this.reservedHandoffs.has(msg.handoffId)
    ) {
      this.comm.send('HANDOFF_REJECTED', {
        handoffId: msg.handoffId,
        receiverId: msg.senderId,
        reason: 'DUPLICATE_HANDOFF'
      });
      return;
    }

    const peer = this.comm.getPeer(msg.senderId);
    if (!peer || peer.status !== 'CONNECTED' || !this.isPortalActiveForPeer(msg.senderId)) {
      this.comm.send('HANDOFF_REJECTED', {
        handoffId: msg.handoffId,
        receiverId: msg.senderId,
        reason: 'PORTAL_INACTIVE'
      });
      return;
    }

    const expiryTimer = window.setTimeout(() => {
      this.reservedHandoffs.delete(msg.handoffId);
    }, RESERVATION_TTL_MS);

    this.reservedHandoffs.set(msg.handoffId, {
      ball: msg.ball,
      senderId: msg.senderId,
      expiryTimer
    });

    this.comm.send('HANDOFF_PREPARED', {
      handoffId: msg.handoffId,
      receiverId: msg.senderId
    });
  }

  /**
   * Phase 2 (Source): Commits the transfer upon receiving HANDOFF_PREPARED.
   * @param {object} msg
   */
  handleHandoffPrepared(msg) {
    if (msg.receiverId !== this.windowId) return;
    if (this.state !== HandoffState.SENT || msg.handoffId !== this.activeHandoffId) return;

    this.clearTimeoutTimer();
    this.state = HandoffState.PREPARED;
    this.handoffCount++;

    this.comm.send('HANDOFF_COMMITTED', {
      handoffId: msg.handoffId,
      receiverId: msg.senderId
    });

    this.state = HandoffState.COMMITTED;
    this.pendingSnapshot = null;
    this.pendingDirection = null;
    this.activeHandoffId = null;
    this.transferLock = false;
    this.state = HandoffState.IDLE;

    this.onStateChange();
  }

  /**
   * Phase 2 (Destination): Activates the reserved ball only after HANDOFF_COMMITTED.
   * @param {object} msg
   */
  handleHandoffCommitted(msg) {
    if (msg.receiverId !== this.windowId) return;

    const reserved = this.reservedHandoffs.get(msg.handoffId);
    if (!reserved) return;

    clearTimeout(reserved.expiryTimer);
    this.reservedHandoffs.delete(msg.handoffId);
    this.processedHandoffs.set(msg.handoffId, Date.now());

    this.onOwnershipAuthoritative();
    this.physics.activateReceivedBall(reserved.ball);
    this.handoffCount++;

    this.onLog(`Ball committed <- ${reserved.senderId.slice(0, 8)} (y=${Math.round(reserved.ball.y)})`);
    this.onStateChange();
  }

  /**
   * Cancels a reserved handoff if the source aborted before commit.
   * @param {object} msg
   */
  handleHandoffAborted(msg) {
    if (msg.receiverId !== this.windowId) return;
    const reserved = this.reservedHandoffs.get(msg.handoffId);
    if (!reserved) return;

    clearTimeout(reserved.expiryTimer);
    this.reservedHandoffs.delete(msg.handoffId);
    this.processedHandoffs.set(msg.handoffId, Date.now());
  }

  handleRejectedHandoff(msg) {
    if (msg.receiverId !== this.windowId) return;
    if (msg.handoffId !== this.activeHandoffId) return;

    this.clearTimeoutTimer();
    this.recoverLocalBall(`Handoff rejected (${msg.reason || 'UNKNOWN'})`);
  }

  handleHandoffTimeout(handoffId) {
    if (this.state !== HandoffState.SENT || this.activeHandoffId !== handoffId) return;

    // Notify destination to discard reservation so late arrival cannot activate
    const targetPeerId = this.findPendingReceiverId();
    if (targetPeerId) {
      this.comm.send('HANDOFF_ABORTED', {
        handoffId,
        receiverId: targetPeerId
      });
    }

    this.recoverLocalBall('Handoff prepare timeout — aborted & recovered locally');
  }

  findPendingReceiverId() {
    for (const peer of this.comm.getConnectedPeers()) {
      if (this.isPortalActiveForPeer(peer.id)) {
        return peer.id;
      }
    }
    return null;
  }

  recoverLocalBall(reason) {
    this.state = HandoffState.FAILED;
    if (this.pendingSnapshot) {
      const snap = { ...this.pendingSnapshot };
      if (this.pendingDirection === 'right') {
        snap.x = Math.max(snap.radius + 2, this.physics.width - snap.radius - 2);
        snap.vx = -Math.abs(snap.vx);
      } else {
        snap.x = snap.radius + 2;
        snap.vx = Math.abs(snap.vx);
      }
      this.physics.activateReceivedBall(snap);
    }

    this.pendingSnapshot = null;
    this.pendingDirection = null;
    this.activeHandoffId = null;
    this.transferLock = false;
    this.state = HandoffState.IDLE;

    this.onLog(reason);
    this.onStateChange();
  }

  /**
   * Coordinates local spawn/reset so peers deactivate any stale ball.
   * Uses (spawnTimestamp, windowId) to resolve simultaneous clicks deterministically.
   * @param {'SPAWN_REQUEST'|'RESET_REQUEST'} type
   */
  broadcastLocalSpawn(type = 'SPAWN_REQUEST') {
    this.clearTimeoutTimer();
    this.pendingSnapshot = null;
    this.pendingDirection = null;
    this.activeHandoffId = null;
    this.transferLock = false;
    this.state = HandoffState.IDLE;
    this.lastSpawnTimestamp = Date.now();
    this.onOwnershipAuthoritative();

    this.comm.send(type, {
      ballId: this.physics.ball.id,
      spawnTimestamp: this.lastSpawnTimestamp
    });
    this.onStateChange();
  }

  handleRemoteSpawn(msg) {
    const remoteTs = msg.spawnTimestamp || 0;
    if (
      this.physics.ball.active &&
      (remoteTs < this.lastSpawnTimestamp ||
        (remoteTs === this.lastSpawnTimestamp && msg.senderId < this.windowId))
    ) {
      return;
    }

    this.clearTimeoutTimer();
    this.pendingSnapshot = null;
    this.pendingDirection = null;
    this.activeHandoffId = null;
    this.transferLock = false;
    this.state = HandoffState.IDLE;
    this.physics.deactivateBall();
    this.onLog('Peer spawned/reset ball — local ball deactivated');
    this.onStateChange();
  }

  pruneProcessedHandoffs() {
    const now = Date.now();
    for (const [id, ts] of this.processedHandoffs.entries()) {
      if (now - ts > DEDUP_TTL_MS) {
        this.processedHandoffs.delete(id);
      }
    }
  }

  clearTimeoutTimer() {
    if (this.timeoutTimer !== null) {
      clearTimeout(this.timeoutTimer);
      this.timeoutTimer = null;
    }
  }

  cleanup() {
    this.clearTimeoutTimer();
    for (const reserved of this.reservedHandoffs.values()) {
      clearTimeout(reserved.expiryTimer);
    }
    this.reservedHandoffs.clear();
    this.processedHandoffs.clear();
  }
}

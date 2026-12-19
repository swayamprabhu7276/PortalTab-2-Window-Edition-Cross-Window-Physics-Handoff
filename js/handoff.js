/**
 * Cross-Window Handoff Protocol & Ownership State Machine
 *
 * Ensures single-ball ownership across windows using transfer locks,
 * unique handoff IDs, deduplication cache, and acknowledgement timeouts.
 */

import { createMessageId } from './communication.js';
import { mapBallCoordinatesForHandoff } from './geometry.js';

export const HandoffState = {
  IDLE: 'IDLE',
  PREPARING: 'PREPARING',
  SENT: 'SENT',
  ACKNOWLEDGED: 'ACKNOWLEDGED',
  COMMITTED: 'COMMITTED',
  FAILED: 'FAILED'
};

const HANDOFF_TIMEOUT_MS = 350;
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

    this.processedHandoffs = new Map();
    this.handoffCount = 0;

    this.isPortalActiveForPeer = () => false;
    this.onLog = () => {};
    this.onStateChange = () => {};
  }

  initialize() {
    this.comm.on('HANDOFF_REQUEST', (msg) => this.receiveBallHandoff(msg));
    this.comm.on('HANDOFF_ACCEPTED', (msg) => this.acknowledgeBallHandoff(msg));
    this.comm.on('HANDOFF_REJECTED', (msg) => this.handleRejectedHandoff(msg));
    this.comm.on('HANDOFF_COMMITTED', (msg) => {
      if (msg.receiverId === this.windowId) {
        this.onStateChange();
      }
    });
    this.comm.on('SPAWN_REQUEST', (msg) => this.handleRemoteSpawn(msg));
    this.comm.on('RESET_REQUEST', (msg) => this.handleRemoteSpawn(msg));
  }

  /**
   * Initiates a ball transfer to an adjacent peer window.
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

    this.onLog(`Handoff sent -> ${peer.id.slice(0, 8)} (${direction.toUpperCase()})`);
    this.onStateChange();
    return true;
  }

  /**
   * Handles incoming HANDOFF_REQUEST from an adjacent peer.
   * @param {object} msg
   */
  receiveBallHandoff(msg) {
    if (msg.receiverId !== this.windowId) return;

    this.pruneProcessedHandoffs();

    if (!msg.handoffId || this.processedHandoffs.has(msg.handoffId)) {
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

    this.processedHandoffs.set(msg.handoffId, Date.now());
    this.physics.activateReceivedBall(msg.ball);
    this.handoffCount++;

    this.comm.send('HANDOFF_ACCEPTED', {
      handoffId: msg.handoffId,
      receiverId: msg.senderId
    });

    this.onLog(`Ball received <- ${msg.senderId.slice(0, 8)} (y=${Math.round(msg.ball.y)})`);
    this.onStateChange();
  }

  /**
   * Handles HANDOFF_ACCEPTED from the receiving peer.
   * @param {object} msg
   */
  acknowledgeBallHandoff(msg) {
    if (msg.receiverId !== this.windowId) return;
    if (this.state !== HandoffState.SENT || msg.handoffId !== this.activeHandoffId) return;

    this.clearTimeoutTimer();
    this.state = HandoffState.ACKNOWLEDGED;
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
   * Handles HANDOFF_REJECTED by safely recovering the ball locally.
   * @param {object} msg
   */
  handleRejectedHandoff(msg) {
    if (msg.receiverId !== this.windowId) return;
    if (msg.handoffId !== this.activeHandoffId) return;

    this.clearTimeoutTimer();
    this.recoverLocalBall(`Handoff rejected (${msg.reason || 'UNKNOWN'})`);
  }

  handleHandoffTimeout(handoffId) {
    if (this.state !== HandoffState.SENT || this.activeHandoffId !== handoffId) return;
    this.recoverLocalBall('Handoff acknowledgement timeout — recovered locally');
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
   * @param {'SPAWN_REQUEST'|'RESET_REQUEST'} type
   */
  broadcastLocalSpawn(type = 'SPAWN_REQUEST') {
    this.clearTimeoutTimer();
    this.pendingSnapshot = null;
    this.pendingDirection = null;
    this.activeHandoffId = null;
    this.transferLock = false;
    this.state = HandoffState.IDLE;

    this.comm.send(type, {
      ballId: this.physics.ball.id
    });
    this.onStateChange();
  }

  handleRemoteSpawn() {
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
    this.processedHandoffs.clear();
  }
}

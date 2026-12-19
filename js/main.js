/**
 * PORTALTAB — Application Entry Point
 *
 * Coordinates initialization, geometry polling, adjacency evaluation,
 * physics simulation, cross-window handoff, and graceful teardown.
 */

import { generateWindowId, PeerCommunication } from './communication.js';
import {
  getWindowBounds,
  calculateWindowAdjacency,
  calculatePortalAlignment
} from './geometry.js';
import { PhysicsEngine } from './physics.js';
import { HandoffManager } from './handoff.js';
import { UIController } from './ui.js';

const GEOMETRY_POLL_MS = 200;

function initializeApplication() {
  const windowId = generateWindowId();
  const canvas = document.getElementById('physics-canvas');
  const container = document.getElementById('canvas-container');

  const ui = new UIController();
  const physics = new PhysicsEngine(canvas, container);

  let currentBounds = getWindowBounds(windowId, canvas);
  let leftPeer = null;
  let rightPeer = null;
  let leftPortal = { active: false, startY: 0, endY: 0 };
  let rightPortal = { active: false, startY: 0, endY: 0 };
  let geometryTimer = null;
  const startedAt = Date.now();
  let ownershipAuthoritative = false;

  const comm = new PeerCommunication(
    windowId,
    () => {
      currentBounds = getWindowBounds(windowId, canvas);
      return currentBounds;
    },
    () => ({
      hasBall: physics.ball.active || handoff.transferLock,
      authoritative: ownershipAuthoritative,
      startedAt
    })
  );

  const handoff = new HandoffManager(windowId, comm, physics);

  function reconcileInitialOwnership(connectedPeers) {
    if (!physics.ball.active || ownershipAuthoritative || handoff.transferLock) {
      return;
    }

    for (const peer of connectedPeers) {
      if (!peer.hasBall) continue;
      const peerWins =
        peer.authoritative ||
        peer.startedAt < startedAt ||
        (peer.startedAt === startedAt && peer.id < windowId);

      if (peerWins) {
        physics.deactivateBall();
        ui.setLog(`Peer ${peer.id.slice(0, 8)} owns active ball — yielded initial ball`);
        return;
      }
    }
  }

  function refreshGeometryAndPortals() {
    currentBounds = getWindowBounds(windowId, canvas);
    const connectedPeers = comm.getConnectedPeers();

    let nextLeftPeer = null;
    let nextRightPeer = null;
    let nextLeftPortal = { active: false, startY: 0, endY: 0 };
    let nextRightPortal = { active: false, startY: 0, endY: 0 };

    for (const peer of connectedPeers) {
      if (!peer.bounds) continue;
      const adj = calculateWindowAdjacency(currentBounds, peer.bounds);
      if (!adj.adjacent) continue;

      if (adj.side === 'left' && !nextLeftPeer) {
        const alignment = calculatePortalAlignment(currentBounds, peer.bounds, 'left');
        if (alignment.active) {
          nextLeftPeer = peer;
          nextLeftPortal = alignment;
        }
      } else if (adj.side === 'right' && !nextRightPeer) {
        const alignment = calculatePortalAlignment(currentBounds, peer.bounds, 'right');
        if (alignment.active) {
          nextRightPeer = peer;
          nextRightPortal = alignment;
        }
      }
    }

    leftPeer = nextLeftPeer;
    rightPeer = nextRightPeer;
    leftPortal = nextLeftPortal;
    rightPortal = nextRightPortal;

    physics.setPortals(leftPortal, rightPortal);
    updateHUD();
  }

  function updateHUD() {
    ui.update({
      windowId,
      bounds: currentBounds,
      peers: comm.getConnectedPeers(),
      leftPortalActive: leftPortal.active,
      rightPortalActive: rightPortal.active,
      ballActive: physics.ball.active,
      ballVx: physics.ball.vx,
      ballVy: physics.ball.vy,
      paused: physics.paused,
      handoffCount: handoff.handoffCount
    });
  }

  // Wire callbacks
  handoff.isPortalActiveForPeer = (peerId) => {
    return (leftPeer && leftPeer.id === peerId) || (rightPeer && rightPeer.id === peerId);
  };
  handoff.onOwnershipAuthoritative = () => {
    ownershipAuthoritative = true;
  };
  handoff.onLog = (msg) => ui.setLog(msg);
  handoff.onStateChange = () => updateHUD();

  physics.onPortalCrossing = (direction, ball) => {
    const targetPeer = direction === 'left' ? leftPeer : rightPeer;
    if (!targetPeer) return false;
    ownershipAuthoritative = true;
    return handoff.initiateBallHandoff(direction, ball, targetPeer, currentBounds);
  };
  physics.onFirstInteraction = () => {
    ownershipAuthoritative = true;
    ui.hideCanvasHint();
  };
  physics.onResize = () => refreshGeometryAndPortals();

  comm.onRegistryChange = (connectedPeers) => {
    reconcileInitialOwnership(connectedPeers);
    refreshGeometryAndPortals();
  };
  comm.onPeerDisconnect = (peer, reason) => {
    ui.setLog(`Peer ${peer.id.slice(0, 8)} disconnected (${reason}) — solid walls restored`);
    refreshGeometryAndPortals();
  };

  ui.bindControls({
    onSpawn: () => {
      physics.spawnBall();
      handoff.broadcastLocalSpawn('SPAWN_REQUEST');
      ui.setLog('Spawned new ball in local playground');
      updateHUD();
    },
    onReset: () => {
      physics.resetBall();
      handoff.broadcastLocalSpawn('RESET_REQUEST');
      ui.setLog('Reset ball to center of local playground');
      updateHUD();
    },
    onTogglePause: () => {
      const paused = physics.togglePause();
      ui.setLog(paused ? 'Physics simulation paused' : 'Physics simulation resumed');
      updateHUD();
    },
    onSpeedChange: (speed) => {
      physics.setDefaultSpeed(speed);
    }
  });

  // Initialize subsystems
  physics.initialize();
  physics.spawnBall();

  const commOk = comm.initialize();
  if (!commOk) {
    ui.setBroadcastUnsupported();
  } else {
    handoff.initialize();
    ui.setLog(`Window ${windowId.slice(0, 8)} ready on BroadcastChannel('portaltab-sync')`);
  }

  refreshGeometryAndPortals();

  // Periodic polling for window move/resize & HUD heartbeat age
  geometryTimer = window.setInterval(refreshGeometryAndPortals, GEOMETRY_POLL_MS);

  function cleanupApplication() {
    if (geometryTimer !== null) {
      clearInterval(geometryTimer);
      geometryTimer = null;
    }
    handoff.cleanup();
    comm.cleanup();
    physics.cleanup();
  }

  window.addEventListener('pagehide', cleanupApplication);
  window.addEventListener('beforeunload', cleanupApplication);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initializeApplication);
} else {
  initializeApplication();
}

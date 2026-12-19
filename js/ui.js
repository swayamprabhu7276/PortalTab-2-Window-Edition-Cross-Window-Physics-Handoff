/**
 * UI & HUD Controller
 *
 * Manages DOM telemetry updates, button bindings, and diagnostics messages
 * without mutating DOM on every animation frame unnecessarily.
 */

export class UIController {
  constructor() {
    this.el = {
      overallPill: document.getElementById('overall-status-pill'),
      overallText: document.getElementById('overall-status-text'),
      badgeLeftPortal: document.getElementById('badge-left-portal'),
      badgeRightPortal: document.getElementById('badge-right-portal'),
      badgeBallOwner: document.getElementById('badge-ball-owner'),
      canvasHint: document.getElementById('canvas-hint'),
      physicsStateTag: document.getElementById('physics-state-tag'),
      btnSpawn: document.getElementById('btn-spawn'),
      btnReset: document.getElementById('btn-reset'),
      btnPause: document.getElementById('btn-pause'),
      speedSlider: document.getElementById('launch-speed-slider'),
      speedValue: document.getElementById('launch-speed-value'),
      peerCountTag: document.getElementById('peer-count-tag'),
      infoWindowId: document.getElementById('info-window-id'),
      infoWindowPos: document.getElementById('info-window-pos'),
      infoWindowSize: document.getElementById('info-window-size'),
      infoPeerId: document.getElementById('info-peer-id'),
      infoPeerStatus: document.getElementById('info-peer-status'),
      infoPortalSide: document.getElementById('info-portal-side'),
      statLeftPortal: document.getElementById('stat-left-portal'),
      statRightPortal: document.getElementById('stat-right-portal'),
      statHeartbeat: document.getElementById('stat-heartbeat'),
      statHandoffCount: document.getElementById('stat-handoff-count'),
      statBallVel: document.getElementById('stat-ball-vel'),
      diagMessage: document.getElementById('diag-message')
    };
  }

  bindControls({ onSpawn, onReset, onTogglePause, onSpeedChange }) {
    this.el.btnSpawn.addEventListener('click', onSpawn);
    this.el.btnReset.addEventListener('click', onReset);
    this.el.btnPause.addEventListener('click', onTogglePause);
    this.el.speedSlider.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this.el.speedValue.textContent = `${val} px/s`;
      onSpeedChange(val);
    });
  }

  hideCanvasHint() {
    this.el.canvasHint.classList.add('is-hidden');
  }

  setLog(message) {
    this.el.diagMessage.textContent = message;
  }

  setBroadcastUnsupported() {
    this.el.overallPill.dataset.state = 'error';
    this.el.overallText.textContent = 'BROADCASTCHANNEL UNSUPPORTED';
    this.setLog('ERROR: BroadcastChannel API is not available in this browser.');
  }

  update({
    windowId,
    bounds,
    peers,
    leftPortalActive,
    rightPortalActive,
    ballActive,
    ballVx,
    ballVy,
    paused,
    handoffCount
  }) {
    const shortId = windowId.slice(0, 8);
    this.el.infoWindowId.textContent = shortId;
    this.el.infoWindowId.title = windowId;
    this.el.infoWindowPos.textContent = `${Math.round(bounds.x)}, ${Math.round(bounds.y)}`;
    this.el.infoWindowSize.textContent = `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`;

    const peerCount = peers.length;
    this.el.peerCountTag.textContent = `${peerCount} ${peerCount === 1 ? 'PEER' : 'PEERS'}`;

    const primaryPeer = peers[0] || null;
    if (primaryPeer) {
      this.el.infoPeerId.textContent = primaryPeer.id.slice(0, 8);
      this.el.infoPeerId.title = primaryPeer.id;
      this.el.infoPeerStatus.textContent = 'CONNECTED';
      this.el.infoPeerStatus.className = 'mono-val status-connected';

      const agoMs = Math.max(0, Date.now() - primaryPeer.lastSeen);
      this.el.statHeartbeat.textContent = `${agoMs} ms ago`;
    } else {
      this.el.infoPeerId.textContent = 'NONE';
      this.el.infoPeerId.title = '';
      this.el.infoPeerStatus.textContent = 'DISCONNECTED';
      this.el.infoPeerStatus.className = 'mono-val status-disconnected';
      this.el.statHeartbeat.textContent = '—';
    }

    // Portal status
    const portalSides = [];
    if (leftPortalActive) portalSides.push('LEFT');
    if (rightPortalActive) portalSides.push('RIGHT');
    this.el.infoPortalSide.textContent = portalSides.length > 0 ? portalSides.join(' + ') : 'NONE';

    this.el.badgeLeftPortal.dataset.active = String(leftPortalActive);
    this.el.badgeLeftPortal.textContent = leftPortalActive ? 'LEFT: PORTAL' : 'LEFT: SOLID';
    this.el.badgeRightPortal.dataset.active = String(rightPortalActive);
    this.el.badgeRightPortal.textContent = rightPortalActive ? 'RIGHT: PORTAL' : 'RIGHT: SOLID';

    this.el.statLeftPortal.textContent = leftPortalActive ? 'ACTIVE' : 'INACTIVE';
    this.el.statLeftPortal.className = `mono-val ${leftPortalActive ? 'status-connected' : ''}`;
    this.el.statRightPortal.textContent = rightPortalActive ? 'ACTIVE' : 'INACTIVE';
    this.el.statRightPortal.className = `mono-val ${rightPortalActive ? 'status-connected' : ''}`;

    // Overall header pill
    if (leftPortalActive || rightPortalActive) {
      this.el.overallPill.dataset.state = 'portal-active';
      this.el.overallText.textContent = 'PORTAL ACTIVE';
    } else if (peerCount > 0) {
      this.el.overallPill.dataset.state = 'connected';
      this.el.overallText.textContent = 'PEER CONNECTED';
    } else {
      this.el.overallPill.dataset.state = 'searching';
      this.el.overallText.textContent = 'SEARCHING FOR PEER';
    }

    // Ball & physics state
    const peerOwnsBall = peers.some((p) => p.hasBall);
    if (ballActive) {
      this.el.badgeBallOwner.dataset.owner = 'local';
      this.el.badgeBallOwner.textContent = 'OWNER: LOCAL';
    } else if (peerOwnsBall) {
      this.el.badgeBallOwner.dataset.owner = 'peer';
      this.el.badgeBallOwner.textContent = 'OWNER: PEER';
    } else {
      this.el.badgeBallOwner.dataset.owner = 'none';
      this.el.badgeBallOwner.textContent = 'OWNER: NONE';
    }

    this.el.physicsStateTag.textContent = paused ? 'PAUSED' : 'RUNNING';
    this.el.physicsStateTag.dataset.paused = String(paused);
    this.el.btnPause.textContent = paused ? 'RESUME' : 'PAUSE';

    this.el.statHandoffCount.textContent = String(handoffCount);
    this.el.statBallVel.textContent = ballActive
      ? `${Math.round(ballVx)}, ${Math.round(ballVy)}`
      : '0, 0';
  }
}

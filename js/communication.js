/**
 * Cross-Window Communication & Peer Registry
 *
 * Uses BroadcastChannel ('portaltab-sync') for automatic peer discovery,
 * periodic heartbeats, and message routing between browser windows.
 */

export const CHANNEL_NAME = 'portaltab-sync';
export const HEARTBEAT_INTERVAL_MS = 500;
export const PEER_TIMEOUT_MS = 1500;
export const PEER_PRUNE_MS = 10000;

/**
 * Generates a unique identifier for this browser window instance.
 * @returns {string}
 */
export function generateWindowId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `win-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Generates a unique message identifier.
 * @returns {string}
 */
export function createMessageId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class PeerCommunication {
  /**
   * @param {string} windowId
   * @param {() => object} getBoundsFn
   * @param {() => { hasBall: boolean, authoritative: boolean, startedAt: number }} getBallStateFn
   */
  constructor(windowId, getBoundsFn, getBallStateFn) {
    this.windowId = windowId;
    this.getBounds = getBoundsFn;
    this.getBallState = getBallStateFn;
    this.channel = null;
    this.supported = typeof BroadcastChannel !== 'undefined';
    this.peers = new Map();
    this.handlers = new Map();
    this.heartbeatTimer = null;
    this.watchdogTimer = null;
    this.onRegistryChange = null;
    this.onPeerDisconnect = null;
    this.boundOnMessage = this.handleMessage.bind(this);
  }

  /**
   * Opens the BroadcastChannel, starts discovery and heartbeat loops.
   * @returns {boolean}
   */
  initialize() {
    if (!this.supported) {
      return false;
    }

    this.channel = new BroadcastChannel(CHANNEL_NAME);
    this.channel.addEventListener('message', this.boundOnMessage);

    this.discoverPeers();
    this.startHeartbeat();
    return true;
  }

  /**
   * Registers a callback for a specific message type.
   * @param {string} type
   * @param {(msg: object) => void} callback
   */
  on(type, callback) {
    this.handlers.set(type, callback);
  }

  /**
   * Broadcasts a message to all other windows on the channel.
   * @param {string} type
   * @param {object} payload
   * @returns {boolean}
   */
  send(type, payload = {}) {
    if (!this.channel) return false;
    try {
      this.channel.postMessage({
        type,
        messageId: createMessageId(),
        senderId: this.windowId,
        timestamp: Date.now(),
        ...payload
      });
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * Broadcasts initial HELLO packet for peer discovery.
   */
  discoverPeers() {
    this.send('HELLO', {
      bounds: this.getBounds(),
      ...this.getBallState()
    });
  }

  /**
   * Starts periodic HEARTBEAT broadcasts and peer timeout watchdog.
   */
  startHeartbeat() {
    this.stopHeartbeat();

    this.heartbeatTimer = window.setInterval(() => {
      this.send('HEARTBEAT', {
        bounds: this.getBounds(),
        ...this.getBallState()
      });
    }, HEARTBEAT_INTERVAL_MS);

    this.watchdogTimer = window.setInterval(() => {
      this.checkPeerHeartbeat();
    }, 250);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.watchdogTimer !== null) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  /**
   * Processes incoming BroadcastChannel messages, ignoring self-originated ones.
   * @param {MessageEvent} event
   */
  handleMessage(event) {
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || !msg.type) return;
    if (msg.senderId === this.windowId) return;

    if (msg.type === 'HELLO' || msg.type === 'HEARTBEAT') {
      const wasUnknown = !this.peers.has(msg.senderId);
      this.updatePeerRegistry(msg);
      if (msg.type === 'HELLO' && wasUnknown) {
        // Reply immediately so the newly opened window discovers us without waiting 500ms
        this.send('HEARTBEAT', {
          bounds: this.getBounds(),
          ...this.getBallState()
        });
      }
    } else if (msg.type === 'GOODBYE') {
      this.markPeerDisconnected(msg.senderId, 'Peer closed window');
    }

    const handler = this.handlers.get(msg.type);
    if (handler) {
      handler(msg);
    }
  }

  /**
   * Updates or creates a peer record in the registry.
   * @param {object} msg
   */
  updatePeerRegistry(msg) {
    const existing = this.peers.get(msg.senderId);
    const wasDisconnected = existing && existing.status !== 'CONNECTED';

    this.peers.set(msg.senderId, {
      id: msg.senderId,
      bounds: msg.bounds || (existing ? existing.bounds : null),
      hasBall: Boolean(msg.hasBall),
      authoritative: Boolean(msg.authoritative),
      startedAt: typeof msg.startedAt === 'number' ? msg.startedAt : Date.now(),
      lastSeen: Date.now(),
      status: 'CONNECTED'
    });

    if (!existing || wasDisconnected || this.onRegistryChange) {
      this.onRegistryChange?.(this.getConnectedPeers());
    }
  }

  /**
   * Checks all peers for heartbeat timeout (> PEER_TIMEOUT_MS).
   */
  checkPeerHeartbeat() {
    const now = Date.now();
    let changed = false;

    for (const [peerId, peer] of this.peers.entries()) {
      const elapsed = now - peer.lastSeen;
      if (peer.status === 'CONNECTED' && elapsed > PEER_TIMEOUT_MS) {
        peer.status = 'DISCONNECTED';
        changed = true;
        this.onPeerDisconnect?.(peer, 'Heartbeat timeout');
      } else if (peer.status === 'DISCONNECTED' && elapsed > PEER_PRUNE_MS) {
        this.peers.delete(peerId);
        changed = true;
      }
    }

    if (changed) {
      this.onRegistryChange?.(this.getConnectedPeers());
    }
  }

  /**
   * Immediately marks a peer disconnected (e.g. on GOODBYE).
   * @param {string} peerId
   * @param {string} reason
   */
  markPeerDisconnected(peerId, reason) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    if (peer.status !== 'DISCONNECTED') {
      peer.status = 'DISCONNECTED';
      this.onPeerDisconnect?.(peer, reason);
      this.onRegistryChange?.(this.getConnectedPeers());
    }
  }

  /**
   * @returns {Array<object>}
   */
  getConnectedPeers() {
    const list = [];
    for (const peer of this.peers.values()) {
      if (peer.status === 'CONNECTED') {
        list.push(peer);
      }
    }
    return list;
  }

  /**
   * @param {string} peerId
   * @returns {object|null}
   */
  getPeer(peerId) {
    return this.peers.get(peerId) || null;
  }

  /**
   * Sends GOODBYE, stops timers, and closes the BroadcastChannel.
   */
  cleanup() {
    this.send('GOODBYE', {});
    this.stopHeartbeat();
    if (this.channel) {
      this.channel.removeEventListener('message', this.boundOnMessage);
      this.channel.close();
      this.channel = null;
    }
    this.peers.clear();
  }
}

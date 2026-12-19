/**
 * Window Geometry & Coordinate Mapping Utilities
 *
 * Translates between local canvas coordinates, browser viewport coordinates,
 * and shared desktop screen coordinates.
 */

export const ADJACENCY_TOLERANCE_PX = 60;
export const MIN_PORTAL_OVERLAP_PX = 80;

/**
 * Collects the current browser window's desktop geometry and canvas offsets.
 * Note: Browser chrome offsets (tabs, address bar, window borders) are approximated
 * using outerWidth/outerHeight minus innerWidth/innerHeight.
 *
 * @param {string} windowId
 * @param {HTMLCanvasElement|null} canvasEl
 * @returns {object}
 */
export function getWindowBounds(windowId, canvasEl = null) {
  const screenX = typeof window.screenX === 'number' ? window.screenX : (window.screenLeft || 0);
  const screenY = typeof window.screenY === 'number' ? window.screenY : (window.screenTop || 0);
  const innerWidth = window.innerWidth;
  const innerHeight = window.innerHeight;
  const outerWidth = window.outerWidth || innerWidth;
  const outerHeight = window.outerHeight || innerHeight;

  const chromeOffsetX = Math.max(0, Math.round((outerWidth - innerWidth) / 2));
  const chromeOffsetY = Math.max(0, outerHeight - innerHeight);

  const rect = canvasEl ? canvasEl.getBoundingClientRect() : null;

  return {
    id: windowId,
    x: screenX + chromeOffsetX,
    y: screenY + chromeOffsetY,
    width: innerWidth,
    height: innerHeight,
    screenX,
    screenY,
    outerWidth,
    outerHeight,
    chromeOffsetX,
    chromeOffsetY,
    canvasLeft: rect ? rect.left : 0,
    canvasTop: rect ? rect.top : 0,
    canvasWidth: rect ? rect.width : innerWidth,
    canvasHeight: rect ? rect.height : innerHeight,
    timestamp: Date.now()
  };
}

/**
 * Determines whether a peer window is adjacent to the local window.
 * Prioritizes horizontal (left/right) adjacency for 2-window portal handoff.
 *
 * @param {object} localBounds
 * @param {object} peerBounds
 * @param {number} tolerance
 * @param {number} minOverlap
 * @returns {{ adjacent: boolean, side: 'left'|'right'|'top'|'bottom'|null, edgeDistance: number, overlap: number }}
 */
export function calculateWindowAdjacency(
  localBounds,
  peerBounds,
  tolerance = ADJACENCY_TOLERANCE_PX,
  minOverlap = MIN_PORTAL_OVERLAP_PX
) {
  if (!localBounds || !peerBounds) {
    return { adjacent: false, side: null, edgeDistance: Infinity, overlap: 0 };
  }

  // Vertical overlap between local and peer viewports
  const overlapTop = Math.max(localBounds.y, peerBounds.y);
  const overlapBottom = Math.min(localBounds.y + localBounds.height, peerBounds.y + peerBounds.height);
  const verticalOverlap = overlapBottom - overlapTop;

  if (verticalOverlap >= minOverlap) {
    const rightEdgeDist = Math.abs((localBounds.x + localBounds.width) - peerBounds.x);
    const leftEdgeDist = Math.abs((peerBounds.x + peerBounds.width) - localBounds.x);

    if (rightEdgeDist <= tolerance && rightEdgeDist <= leftEdgeDist) {
      return { adjacent: true, side: 'right', edgeDistance: rightEdgeDist, overlap: verticalOverlap };
    }

    if (leftEdgeDist <= tolerance) {
      return { adjacent: true, side: 'left', edgeDistance: leftEdgeDist, overlap: verticalOverlap };
    }
  }

  // Horizontal overlap (for optional vertical portal awareness)
  const overlapLeft = Math.max(localBounds.x, peerBounds.x);
  const overlapRight = Math.min(localBounds.x + localBounds.width, peerBounds.x + peerBounds.width);
  const horizontalOverlap = overlapRight - overlapLeft;

  if (horizontalOverlap >= minOverlap) {
    const bottomEdgeDist = Math.abs((localBounds.y + localBounds.height) - peerBounds.y);
    const topEdgeDist = Math.abs((peerBounds.y + peerBounds.height) - localBounds.y);

    if (bottomEdgeDist <= tolerance && bottomEdgeDist <= topEdgeDist) {
      return { adjacent: true, side: 'bottom', edgeDistance: bottomEdgeDist, overlap: horizontalOverlap };
    }
    if (topEdgeDist <= tolerance) {
      return { adjacent: true, side: 'top', edgeDistance: topEdgeDist, overlap: horizontalOverlap };
    }
  }

  return { adjacent: false, side: null, edgeDistance: Infinity, overlap: 0 };
}

/**
 * Computes the aligned portal span on the local canvas edge for visual rendering.
 *
 * @param {object} localBounds
 * @param {object} peerBounds
 * @param {'left'|'right'} side
 * @returns {{ active: boolean, startY: number, endY: number }}
 */
export function calculatePortalAlignment(localBounds, peerBounds, side) {
  if (!localBounds || !peerBounds || (side !== 'left' && side !== 'right')) {
    return { active: false, startY: 0, endY: 0 };
  }

  const localCanvasDesktopTop = localBounds.y + localBounds.canvasTop;
  const localCanvasDesktopBottom = localCanvasDesktopTop + localBounds.canvasHeight;
  const peerCanvasDesktopTop = peerBounds.y + peerBounds.canvasTop;
  const peerCanvasDesktopBottom = peerCanvasDesktopTop + peerBounds.canvasHeight;

  const overlapTop = Math.max(localCanvasDesktopTop, peerCanvasDesktopTop);
  const overlapBottom = Math.min(localCanvasDesktopBottom, peerCanvasDesktopBottom);

  if (overlapBottom - overlapTop < MIN_PORTAL_OVERLAP_PX * 0.5) {
    return { active: false, startY: 0, endY: 0 };
  }

  return {
    active: true,
    startY: Math.max(0, overlapTop - localCanvasDesktopTop),
    endY: Math.min(localBounds.canvasHeight, overlapBottom - localCanvasDesktopTop)
  };
}

/**
 * Maps a ball's local canvas position in the source window to the corresponding
 * local canvas position in the destination window via shared desktop coordinates.
 *
 * @param {object} ball
 * @param {object} sourceBounds
 * @param {object} destBounds
 * @param {'left'|'right'} direction
 * @returns {{ x: number, y: number, rawY: number, desktopY: number }}
 */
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

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EYE_HEIGHT_M,
  DEFAULT_MARKER_DISTANCE_M,
  MARKER_FLOOR_Y,
  formatVec3,
  horizontalDistance,
  markerFloorYForReferenceSpace,
  markerPositionFromHead,
} from '../src/xr/pose-math.js';
import type { PoseSample, Quat } from '../src/xr/session-state.js';

function pose(
  position = { x: 0, y: 1.6, z: 0 },
  orientation: Quat = { x: 0, y: 0, z: 0, w: 1 },
): PoseSample {
  return { position, orientation, emulatedPosition: false };
}

function yaw(radians: number): Quat {
  return {
    x: 0,
    y: Math.sin(radians / 2),
    z: 0,
    w: Math.cos(radians / 2),
  };
}

function pitch(radians: number): Quat {
  return {
    x: Math.sin(radians / 2),
    y: 0,
    z: 0,
    w: Math.cos(radians / 2),
  };
}

describe('markerPositionFromHead', () => {
  it('places the marker at a fixed eye-based distance in front of the viewer', () => {
    const result = markerPositionFromHead(
      pose({ x: 2, y: 1.7, z: 5 }),
      2.5,
      0.02,
    );

    expect(result.x).toBeCloseTo(2, 8);
    expect(result.y).toBeCloseTo(0.02, 8);
    expect(result.z).toBeCloseTo(2.5, 8);
  });

  it('rotates the marker direction with head yaw', () => {
    const result = markerPositionFromHead(
      pose({ x: 2, y: 1.6, z: 5 }, yaw(Math.PI / 2)),
    );

    expect(result.x).toBeCloseTo(2 - DEFAULT_MARKER_DISTANCE_M, 8);
    expect(result.y).toBeCloseTo(MARKER_FLOOR_Y, 8);
    expect(result.z).toBeCloseTo(5, 8);
  });

  it('projects a pitched forward vector onto the horizontal plane', () => {
    const result = markerPositionFromHead(
      pose({ x: 0, y: 1.6, z: 0 }, pitch(Math.PI / 4)),
      DEFAULT_MARKER_DISTANCE_M,
    );

    expect(result.x).toBeCloseTo(0, 8);
    expect(result.z).toBeCloseTo(-DEFAULT_MARKER_DISTANCE_M, 8);
  });

  it('uses a deterministic forward fallback when looking nearly straight up', () => {
    const result = markerPositionFromHead(
      pose({ x: 3, y: 1.6, z: 4 }, pitch(Math.PI / 2)),
      1.25,
    );

    expect(result.x).toBeCloseTo(3, 8);
    expect(result.z).toBeCloseTo(2.75, 8);
  });
});

describe('markerFloorYForReferenceSpace', () => {
  it('uses physical Y=0 in local-floor', () => {
    expect(
      markerFloorYForReferenceSpace(
        pose({ x: 0, y: 1.75, z: 0 }),
        'local-floor',
      ),
    ).toBe(MARKER_FLOOR_Y);
  });

  it('estimates a degraded floor from eye height in local space', () => {
    expect(
      markerFloorYForReferenceSpace(pose({ x: 0, y: 2.1, z: 0 }), 'local'),
    ).toBeCloseTo(2.1 - DEFAULT_EYE_HEIGHT_M, 8);
  });

  it('falls back to the marker offset when the local pose has no finite Y', () => {
    for (const badY of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(
        markerFloorYForReferenceSpace(
          pose({ x: 0, y: badY, z: 0 }),
          'local',
        ),
      ).toBe(MARKER_FLOOR_Y);
    }
  });
});

describe('vector display helpers', () => {
  it('measures horizontal distance without letting height affect it', () => {
    expect(
      horizontalDistance({ x: 1, y: 99, z: 2 }, { x: 4, y: -10, z: 6 }),
    ).toBeCloseTo(5, 8);
    expect(horizontalDistance({ x: 1, y: 0, z: 2 }, { x: 1, y: 2, z: 2 })).toBe(0);
  });

  it('formats vectors with the requested precision', () => {
    expect(formatVec3({ x: 1.234, y: -0.056, z: 8 })).toBe('1.23, -0.06, 8.00');
    expect(formatVec3({ x: 1.234, y: -0.056, z: 8 }, 1)).toBe('1.2, -0.1, 8.0');
  });
});

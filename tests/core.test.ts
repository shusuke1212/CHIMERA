import { describe, expect, it } from 'vitest';
import { wrapAngle } from '../src/core/math';
import { Rng } from '../src/core/rng';
import { pushOutCircle, segmentIntersectsAABB } from '../src/world/geometry';

const box = { minX: -1, maxX: 1, minZ: -1, maxZ: 1, height: 1 };

describe('Rng', () => {
  it('is deterministic for a seed', () => {
    const a = new Rng(42);
    const b = new Rng(42);
    for (let i = 0; i < 100; i++) expect(a.next()).toBe(b.next());
  });
  it('stays in [0,1)', () => {
    const r = new Rng(1);
    for (let i = 0; i < 10000; i++) {
      const x = r.next();
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});

describe('geometry', () => {
  it('detects segment-box intersection', () => {
    expect(segmentIntersectsAABB({ x: -3, z: 0 }, { x: 3, z: 0 }, box)).toBe(true);
    expect(segmentIntersectsAABB({ x: -3, z: 2 }, { x: 3, z: 2 }, box)).toBe(false);
    expect(segmentIntersectsAABB({ x: -3, z: 0 }, { x: -2, z: 0 }, box)).toBe(false);
  });
  it('pushes circles out of boxes', () => {
    const p = pushOutCircle({ x: 1.2, z: 0 }, 0.5, box)!;
    expect(p.x).toBeCloseTo(1.5);
    expect(pushOutCircle({ x: 3, z: 0 }, 0.5, box)).toBeNull();
    const inside = pushOutCircle({ x: 0.9, z: 0 }, 0.3, box)!;
    expect(inside.x).toBeCloseTo(1.3);
  });
  it('wraps angles', () => {
    expect(wrapAngle(3 * Math.PI)).toBeCloseTo(-Math.PI);
    expect(wrapAngle(-Math.PI / 2)).toBeCloseTo(-Math.PI / 2);
  });
});

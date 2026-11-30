import { clamp, v } from '../core/math';
import type { AABB, Vec2 } from '../core/types';

/** 線分 a→b が箱と交わるか (スラブ法)。 */
export function segmentIntersectsAABB(a: Vec2, b: Vec2, box: AABB): boolean {
  let tmin = 0;
  let tmax = 1;
  const axes: [number, number, number, number][] = [
    [a.x, b.x - a.x, box.minX, box.maxX],
    [a.z, b.z - a.z, box.minZ, box.maxZ],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return false;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return false;
  }
  return true;
}

/**
 * 線分 a→b が箱を通る区間 [tIn, tOut] (0〜1)。通らなければ null。
 * (B0) 視線の高さ判定と、奥行き (最初に当たる面) の計算に使う。
 */
export function segmentAABBInterval(a: Vec2, b: Vec2, box: AABB): [number, number] | null {
  let tmin = 0;
  let tmax = 1;
  const axes: [number, number, number, number][] = [
    [a.x, b.x - a.x, box.minX, box.maxX],
    [a.z, b.z - a.z, box.minZ, box.maxZ],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-12) {
      if (o < lo || o > hi) return null;
      continue;
    }
    let t1 = (lo - o) / d;
    let t2 = (hi - o) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  return [tmin, tmax];
}

export function circleOverlapsAABB(p: Vec2, r: number, box: AABB): boolean {
  const dx = p.x - clamp(p.x, box.minX, box.maxX);
  const dz = p.z - clamp(p.z, box.minZ, box.maxZ);
  return dx * dx + dz * dz < r * r;
}

/** 円が箱にめり込んでいれば、押し出した位置を返す。めり込んでいなければ null。 */
export function pushOutCircle(p: Vec2, r: number, box: AABB): Vec2 | null {
  const cx = clamp(p.x, box.minX, box.maxX);
  const cz = clamp(p.z, box.minZ, box.maxZ);
  const dx = p.x - cx;
  const dz = p.z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    return v(cx + (dx / d) * r, cz + (dz / d) * r);
  }
  // 中心が箱の内部にある場合は最も近い面へ押し出す
  const left = p.x - box.minX;
  const right = box.maxX - p.x;
  const top = p.z - box.minZ;
  const bottom = box.maxZ - p.z;
  const m = Math.min(left, right, top, bottom);
  if (m === left) return v(box.minX - r, p.z);
  if (m === right) return v(box.maxX + r, p.z);
  if (m === top) return v(p.x, box.minZ - r);
  return v(p.x, box.maxZ + r);
}

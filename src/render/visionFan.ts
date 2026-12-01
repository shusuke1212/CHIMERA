import type { Vec2 } from '../core/types';
import type { World } from '../world/world';

/**
 * (B0) 視野の扇形の形を作る (描画用、Three.js に依存しない)。
 *
 * 視野角を rays 本の光線に分け、光線ごとに「見える区間」(World.visibleIntervals) を求める。
 * 低い壁の真後ろの死角は塗らず、その先の見える区間だけを塗る。
 *
 * 隣り合う 2 本の光線の間は、次のように塗る:
 * - 両方の見える区間の数が同じで、対応する区間どうしが重なるとき: 区間の端を結んだ四角形 (なめらかな縁)。
 * - そうでないとき (死角の始まり・終わりが光線の間にあるとき): 各光線の区間を、光線の両側に
 *   半分ずつの幅で扇形の帯として塗る。縁は階段状になるが、見えない場所へ細い三角形を伸ばさない。
 */
export interface FanShape {
  /** 地面上の頂点 [x0, z0, x1, z1, …] */
  points: number[];
  /** 三角形の頂点番号 */
  triangles: number[];
}

export function buildVisionFan(
  world: World,
  origin: Vec2,
  heading: number,
  fov: number,
  range: number,
  eyeHeight: number,
  rays = 64,
): FanShape {
  const angles: number[] = [];
  const spans: [number, number][][] = [];
  for (let i = 0; i <= rays; i++) {
    const a = heading - fov / 2 + (fov * i) / rays;
    angles.push(a);
    spans.push(world.visibleIntervals(origin, a, range, eyeHeight));
  }
  const points: number[] = [];
  const triangles: number[] = [];
  const pt = (a: number, d: number): number => {
    points.push(origin.x + Math.cos(a) * d, origin.z + Math.sin(a) * d);
    return points.length / 2 - 1;
  };
  // 光線 a0 の区間 [d0, d1] と光線 a1 の区間 [e0, e1] を結ぶ四角形 (原点では三角形)
  const quad = (a0: number, d0: number, d1: number, a1: number, e0: number, e1: number) => {
    if (d0 === 0 && e0 === 0) {
      // 原点から始まる区間は三角形 1 枚
      triangles.push(pt(a0, 0), pt(a0, d1), pt(a1, e1));
      return;
    }
    const p0 = pt(a0, d0);
    const p1 = pt(a0, d1);
    const q1 = pt(a1, e1);
    const q0 = pt(a1, e0);
    triangles.push(p0, p1, q1, p0, q1, q0);
  };
  for (let i = 0; i < rays; i++) {
    const A = spans[i];
    const B = spans[i + 1];
    const a0 = angles[i];
    const a1 = angles[i + 1];
    const paired = A.length === B.length && A.every((s, k) => s[0] <= B[k][1] && B[k][0] <= s[1]);
    if (paired) {
      A.forEach((s, k) => quad(a0, s[0], s[1], a1, B[k][0], B[k][1]));
    } else {
      const mid = (a0 + a1) / 2;
      for (const s of A) quad(a0, s[0], s[1], mid, s[0], s[1]);
      for (const s of B) quad(mid, s[0], s[1], a1, s[0], s[1]);
    }
  }
  return { points, triangles };
}

/** 点 p が扇形の中に入っているか (検証用) */
export function fanContains(shape: FanShape, p: Vec2): boolean {
  const P = shape.points;
  const T = shape.triangles;
  for (let i = 0; i < T.length; i += 3) {
    const ax = P[T[i] * 2], az = P[T[i] * 2 + 1];
    const bx = P[T[i + 1] * 2], bz = P[T[i + 1] * 2 + 1];
    const cx = P[T[i + 2] * 2], cz = P[T[i + 2] * 2 + 1];
    const d1 = (bx - ax) * (p.z - az) - (bz - az) * (p.x - ax);
    const d2 = (cx - bx) * (p.z - bz) - (cz - bz) * (p.x - bx);
    const d3 = (ax - cx) * (p.z - cz) - (az - cz) * (p.x - cx);
    const neg = d1 < 0 || d2 < 0 || d3 < 0;
    const pos = d1 > 0 || d2 > 0 || d3 > 0;
    if (!(neg && pos)) return true;
  }
  return false;
}

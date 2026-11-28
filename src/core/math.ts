import type { Vec2 } from './types';

export const TAU = Math.PI * 2;

export const v = (x: number, z: number): Vec2 => ({ x, z });
export const add = (a: Vec2, b: Vec2): Vec2 => v(a.x + b.x, a.z + b.z);
export const sub = (a: Vec2, b: Vec2): Vec2 => v(a.x - b.x, a.z - b.z);
export const scale = (a: Vec2, s: number): Vec2 => v(a.x * s, a.z * s);
export const len = (a: Vec2): number => Math.hypot(a.x, a.z);
export const dist = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.z - b.z);
/** 向き θ の単位ベクトル。前方 = (cos θ, sin θ)。 */
export const fromAngle = (theta: number): Vec2 => v(Math.cos(theta), Math.sin(theta));
export const angleTo = (from: Vec2, to: Vec2): number => Math.atan2(to.z - from.z, to.x - from.x);
export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);

/** 角度を [-π, π) に正規化する。 */
export function wrapAngle(a: number): number {
  const r = (((a + Math.PI) % TAU) + TAU) % TAU;
  return r - Math.PI;
}

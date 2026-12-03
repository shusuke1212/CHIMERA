import { add, dist, angleTo, v, wrapAngle } from '../core/math';
import type { Rng } from '../core/rng';
import type { Species, Vec2 } from '../core/types';
import type { SenseParams } from '../species/profiles';
import type { World } from '../world/world';

export type SeenKind = 'food' | 'landmark' | 'agent';

export interface SeenObject {
  kind: SeenKind;
  /** 'food:3' / 'lm:1' / 'agent:cat-0' のような安定ID */
  id: string;
  /** 推定位置 (ノイズあり) */
  pos: Vec2;
  distance: number;
  /** 自分の向きに対する相対角 (rad) */
  bearing: number;
  species?: Species;
}

export interface SmellSense {
  intensity: number;
  /** 匂いが強くなる方向 (相対角)。弱すぎて分からなければ null */
  bearing: number | null;
}

/** (B0) 奥行き: 視野の中の 1 方向について、最初に当たる面までの距離 */
export interface DepthRay {
  /** 自分の向きに対する相対角 (rad) */
  bearing: number;
  /** 最初に当たる面までの距離 (視認距離が上限) */
  distance: number;
  /** 面が見通せる低さか (目の高さより低い障害物)。外壁や高い障害物は false。面に当たらなければ null */
  seeOver: boolean | null;
}

/** (B0) 接触: 身体が障害物・外壁に触れたか */
export interface TouchSense {
  contact: boolean;
  /** 触れた方向 (相対角)。触れていなければ null */
  bearing: number | null;
}

/**
 * 心が受け取る唯一の入力。心は World を直接参照してはならない。
 * v0.1 では自己位置 (pos/heading) は正確に分かる (経路積分が完璧) と仮定する。
 */
export interface Percept {
  time: number;
  dt: number;
  pos: Vec2;
  heading: number;
  energy01: number;
  visible: SeenObject[];
  smell: SmellSense;
  /** 身体が前方の障害物を回避中か / 進めなくなったか (体性感覚) */
  blocked: boolean;
  stuck: boolean;
  arrived: boolean;
  /** (B0) 奥行き。v0.1・v0.2・R1 の知能は使わない */
  depth?: DepthRay[];
  /** (B0) 接触。v0.1・v0.2・R1 の知能は使わない */
  touch?: TouchSense;
  /** (B1) 頭の向き (体の向きに対する相対角、rad。固有感覚)。頭が正面なら 0 */
  head?: number;
  /** (B1) 体の速さ (m/s。固有感覚) */
  speed?: number;
  /** (B1) 視線の先の地面の区画。B1 の知能 (空間の知識) が求めたときだけ入る */
  ground?: GroundView;
  /** (C2a) 視野の中を細かく見た奥行き (面の位置と高さ)。C2a の知能 (空間の特徴の信念) が求めたときだけ入る */
  surfaces?: SurfaceScan;
  /** (C2a) 足元 (地面) が見えた区画 (0.5m)。C2a の知能が求めたときだけ入る */
  floor?: GroundView;
}

/**
 * (C2a) 視野の中を細かく見た奥行き。光線ごとに、最初に当たる面までの距離と、その面の高さ。
 * 「面に当たらなかった」は、その線の上に視線を遮る面が見つからなかったことだけを表し、身体が通れることを表さない。
 */
export interface SurfaceScan {
  /** 視認距離 (光線の長さ) */
  range: number;
  rays: {
    /** 体の向きに対する相対角 (rad) */
    bearing: number;
    /** 最初に当たる面までの距離。面が無ければ range */
    distance: number;
    /** 当たった面の高さ (m)。外壁は Infinity。面に当たらなければ null */
    height: number | null;
  }[];
}

/**
 * (B1) 視線の先の地面の区画。視野 (視線の向き・視野角・視認距離) に入る区画ごとに、
 * 区画の中心が見えたか (目の高さからの視線が遮られないか) と距離を返す。
 * 「何があるか」ではなく「その場所を見たか」だけを表す。
 */
export interface GroundView {
  cellSize: number;
  /** 区画の番号 (行 × 列数 + 列。原点は施設の左下 −width/2, −depth/2) */
  cells: number[];
  /** 区画の中心までの距離 (m) */
  distances: number[];
  /** 中心が見えたか。false は視野の方向だが手前の面に遮られた区画 */
  visible: boolean[];
  /** (dev.20) 区画の中心の座標 (見た地面の位置。施設の格子を知らなくても使える) */
  xs: number[];
  zs: number[];
}

export interface OtherAgentView {
  id: string;
  species: Species;
  pos: Vec2;
}

export interface SelfView {
  pos: Vec2;
  /** 体の向き */
  heading: number;
  /** (B1) 視線の向き (世界座標)。省略すると体の向き */
  gaze?: number;
}

/** 位置 p が今の視野 (距離・視野角・遮蔽) に入っているか。 */
export function inView(self: SelfView, senses: SenseParams, world: World, p: Vec2): boolean {
  const d = dist(self.pos, p);
  if (d > senses.visionRange) return false;
  if (d > 1e-6) {
    const rel = wrapAngle(angleTo(self.pos, p) - (self.gaze ?? self.heading));
    if (Math.abs(rel) > ((senses.fovDeg / 2) * Math.PI) / 180) return false;
  }
  // (B0) 目の高さから地面上の点への視線が障害物を越えるか
  return world.visibleFrom(self.pos, senses.eyeHeight, p);
}

/**
 * (B0) 視野の中の何方向かの奥行き (乱数を使わない。距離は正確な値で、ノイズは未導入)。
 * (B1) 方向は視線を中心に取る。bearing は体の向きに対する相対角。
 */
export function depthRays(self: SelfView, senses: SenseParams, world: World, rays = 7): DepthRay[] {
  const fov = (senses.fovDeg * Math.PI) / 180;
  const head = self.gaze === undefined ? 0 : wrapAngle(self.gaze - self.heading);
  const out: DepthRay[] = [];
  for (let i = 0; i < rays; i++) {
    const bearing = head - fov / 2 + (fov * i) / (rays - 1);
    const s = world.firstSurface(self.pos, self.heading + bearing, senses.visionRange);
    const hit = s.distance < senses.visionRange - 1e-6;
    out.push({
      bearing,
      distance: s.distance,
      seeOver: hit ? (s.height !== null && s.height < senses.eyeHeight) : null,
    });
  }
  return out;
}

/** (C2a) 視野の中を細かく見た奥行き (乱数を使わない。距離と高さは正確な値で、ノイズは未導入) */
export function surfaceScan(self: SelfView, senses: SenseParams, world: World, rays = 41): SurfaceScan {
  const fov = (senses.fovDeg * Math.PI) / 180;
  const head = self.gaze === undefined ? 0 : wrapAngle(self.gaze - self.heading);
  const R = senses.visionRange;
  const out: SurfaceScan = { range: R, rays: [] };
  for (let i = 0; i < rays; i++) {
    const bearing = head - fov / 2 + (fov * i) / (rays - 1);
    const s = world.firstSurface(self.pos, self.heading + bearing, R);
    const hit = s.distance < R - 1e-6;
    out.rays.push({ bearing, distance: s.distance, height: !hit ? null : s.height === null ? Infinity : s.height });
  }
  return out;
}

/** (B1) 視線の先の地面の区画 (乱数を使わない)。cellSize は空間の知識の区画の大きさ */
export function groundView(self: SelfView, senses: SenseParams, world: World, cellSize = 1, maxRange = Infinity): GroundView {
  const out: GroundView = { cellSize, cells: [], distances: [], visible: [], xs: [], zs: [] };
  const R = Math.min(senses.visionRange, maxRange);
  const cosHalf = Math.cos(((senses.fovDeg / 2) * Math.PI) / 180);
  const gaze = self.gaze ?? self.heading;
  const gx = Math.cos(gaze);
  const gz = Math.sin(gaze);
  const ox = -world.cfg.width / 2;
  const oz = -world.cfg.depth / 2;
  const cols = Math.ceil(world.cfg.width / cellSize);
  const rows = Math.ceil(world.cfg.depth / cellSize);
  const c0 = Math.max(0, Math.floor((self.pos.x - R - ox) / cellSize));
  const c1 = Math.min(cols - 1, Math.floor((self.pos.x + R - ox) / cellSize));
  const r0 = Math.max(0, Math.floor((self.pos.z - R - oz) / cellSize));
  const r1 = Math.min(rows - 1, Math.floor((self.pos.z + R - oz) / cellSize));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const p = v(ox + (c + 0.5) * cellSize, oz + (r + 0.5) * cellSize);
      const dx = p.x - self.pos.x;
      const dz = p.z - self.pos.z;
      const d = Math.hypot(dx, dz);
      if (d > R) continue;
      // 視野角の内側か (視線方向との内積で判定)
      if (d > cellSize * 0.5 && (dx * gx + dz * gz) / d < cosHalf) continue;
      out.cells.push(r * cols + c);
      out.distances.push(d);
      out.visible.push(world.visibleFrom(self.pos, senses.eyeHeight, p));
      out.xs.push(p.x);
      out.zs.push(p.z);
    }
  }
  return out;
}

export function perceive(
  self: SelfView,
  senses: SenseParams,
  world: World,
  others: OtherAgentView[],
  rng: Rng,
): Omit<Percept, 'time' | 'dt' | 'energy01' | 'blocked' | 'stuck' | 'arrived'> {
  const visible: SeenObject[] = [];
  const see = (kind: SeenKind, id: string, p: Vec2, species?: Species) => {
    if (!inView(self, senses, world, p)) return;
    const d = dist(self.pos, p);
    // 遠いほど位置推定が粗くなる
    const sd = senses.noise * (0.3 + d / senses.visionRange);
    const est = add(p, v(rng.gaussian(sd), rng.gaussian(sd)));
    visible.push({ kind, id, pos: est, distance: d, bearing: wrapAngle(angleTo(self.pos, p) - self.heading), species });
  };

  for (const f of world.food) if (f.active) see('food', `food:${f.id}`, f.pos);
  for (const l of world.landmarks) see('landmark', `lm:${l.id}`, l.pos);
  for (const o of others) see('agent', `agent:${o.id}`, o.pos, o.species);

  // 嗅覚: 指数減衰する匂い場の強度と勾配。v0.1 では壁越しにも届く (拡散は未モデル化)。
  let intensity = 0;
  let gx = 0;
  let gz = 0;
  for (const f of world.food) {
    if (!f.active) continue;
    const d = Math.max(dist(self.pos, f.pos), 1e-3);
    const w = Math.exp(-d / senses.smellRange) * senses.smellSensitivity;
    intensity += w;
    gx += (w * (f.pos.x - self.pos.x)) / d;
    gz += (w * (f.pos.z - self.pos.z)) / d;
  }
  intensity = Math.max(0, intensity + rng.gaussian(0.02));
  const bearing =
    intensity > 0.05 && Math.hypot(gx, gz) > 1e-6
      ? wrapAngle(Math.atan2(gz, gx) - self.heading + rng.gaussian(0.15))
      : null;

  return { pos: self.pos, heading: self.heading, visible, smell: { intensity, bearing } };
}

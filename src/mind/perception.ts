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
}

export interface OtherAgentView {
  id: string;
  species: Species;
  pos: Vec2;
}

export interface SelfView {
  pos: Vec2;
  heading: number;
}

/** 位置 p が今の視野 (距離・視野角・遮蔽) に入っているか。 */
export function inView(self: SelfView, senses: SenseParams, world: World, p: Vec2): boolean {
  const d = dist(self.pos, p);
  if (d > senses.visionRange) return false;
  if (d > 1e-6) {
    const rel = wrapAngle(angleTo(self.pos, p) - self.heading);
    if (Math.abs(rel) > ((senses.fovDeg / 2) * Math.PI) / 180) return false;
  }
  return world.lineOfSight(self.pos, p);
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

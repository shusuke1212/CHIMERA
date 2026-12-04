import type { SpeciesProfile } from '../species/profiles';
import { SPACE_CHANNELS, TALL, type SpaceBelief, type SpaceChannel } from './spaceBelief';

/**
 * (C2a) 身体と空間の関係の評価: 「その空間を、自分の身体で、この運動方法で通れるか」(docs/DESIGN_COORDINATION.md §4.3)。
 *
 * 空間の特徴の信念 (証拠) と、そのときの身体能力・運動方法から、評価するたびに求める。結果は記録しない。
 * 将来、姿勢や四肢の制御が加わったら、運動制御の層が示す身体能力と運動方法が増えるだけで、空間の信念はそのまま使える (§4.6 の 1)。
 *
 * C2a では評価の結果を行動選択や運動制御に使わない (観察と表示だけ)。
 */

/** 運動方法。今ある運動だけ (歩く・走る)。跳ぶ・低い姿勢などは未実装 */
export type MotionMode = 'walk' | 'run';

export const MOTION_MODE_LABELS: Record<MotionMode, string> = { walk: '歩く', run: '走る' };

/** 自分の身体能力 (個体が自分について知っていること)。真の地形は含まない */
export interface BodyCapabilities {
  /** 体の半径 (m) */
  radius: number;
  /** 越えられる段差の高さ (m)。今は 0 */
  stepHeight: number;
  /** 目の高さ (m) */
  eyeHeight: number;
  /** その運動方法での速さ (m/s) */
  speed: number;
  /** その運動方法での、面の近くを通る危険の重み (走るほど接触しやすい) */
  riskScale: number;
}

export function bodyCapabilities(profile: SpeciesProfile, mode: MotionMode): BodyCapabilities {
  const b = profile.body;
  return {
    radius: b.radius,
    stepHeight: b.stepHeight,
    eyeHeight: profile.senses.eyeHeight,
    speed: mode === 'run' ? b.runSpeed : b.walkSpeed,
    riskScale: mode === 'run' ? 1.5 : 1,
  };
}

/** 個体自身の推定 (世界側の正解ではない) */
export type Passability = 'passable' | 'costly' | 'blocked' | 'unknown';

export const PASSABILITIES: Passability[] = ['passable', 'costly', 'blocked', 'unknown'];

export const PASSABILITY_LABELS: Record<Passability, string> = {
  passable: '通過可能と推定',
  costly: '通過可能だが負荷・危険があると推定',
  blocked: '通過不能と推定',
  unknown: '判断できない',
};

export interface CellAssessment {
  passability: Passability;
  /** 1m あたりの通過コスト (通過不能は Infinity)。移動負荷 1 + 不確かさ + 危険・負荷 */
  cost: number;
  /** この推定の確かさ (0〜1) */
  confidence: number;
  /** 身体が通れないことを示す証拠の強さ (0〜1) */
  obstacle: number;
  /** 身体が通れることを示す証拠の強さ (0〜1)。視線が通ったことは含めない */
  free: number;
  /** 面の近さによる危険・負荷 (0〜1) */
  near: number;
  /** その区画の証拠のうち、強いもの (推定の根拠) */
  reasons: { channel: SpaceChannel; strength: number }[];
}

/** 評価の重み (仮置き)。接触・進めなかったことは確定情報ではないので、面が見えたより弱く数える */
export const TRAVERSAL = {
  surfaceWeight: 0.95,
  contactWeight: 0.7,
  stallWeight: 0.5,
  /** 足元が見えたことは、身体が通ったことより弱い証拠 */
  floorWeight: 0.7,
  blocked: 0.5,
  costly: 0.2,
  known: 0.2,
  /** 体の外側でこの距離までの面は「近い」(危険・負荷) */
  nearMargin: 0.4,
  unknownCost: 2,
  riskCost: 3,
};

/**
 * 区画 i を、この身体と運動方法で通るときの評価。
 * - 体の半径の範囲にある越えられない面・接触・進めなかった証拠 → 通過不能の側
 * - 体のすぐ外側の面 → 負荷・危険
 * - その区画で身体が通った・足元が見えた → 通過可能の側 (視線が通ったことは使わない)
 */
export function assessCell(
  sb: SpaceBelief,
  i: number,
  time: number,
  cap: BodyCapabilities,
  /**
   * (afr dev.23) 面の位置を知覚している区画か。true の区画の面の証拠は、通過不能の判定に入れない
   * (呼ぶ側が、知覚した面の点と体の幅で別に判断する)。接触・進めなかった証拠・未知の扱いは変えない。省略すると従来どおり
   */
  locatedSurface?: (j: number) => boolean,
): CellAssessment {
  const c = sb.cellCenter(i);
  let obstacle = 0;
  let near = 0;
  // 体の中心をこの区画に置いたとき、体が重なる範囲 (区画の証拠は区画のどこかにある面を表すので、半区画ぶんの余裕を引く)
  const body = Math.max(0, cap.radius - sb.cellSize * 0.5) + 1e-6;
  for (const j of sb.cellsWithin(c, cap.radius + TRAVERSAL.nearMargin + sb.cellSize * 0.5)) {
    const cj = sb.cellCenter(j);
    const d = Math.hypot(cj.x - c.x, cj.z - c.z);
    const h = sb.surfaceHeight[j];
    const surf = sb.evidence('surface', j, time) * (h > cap.stepHeight ? 1 : 0.3);
    if (d <= body) {
      obstacle = Math.max(
        obstacle,
        locatedSurface?.(j) ? 0 : surf * TRAVERSAL.surfaceWeight,
        sb.evidence('contact', j, time) * TRAVERSAL.contactWeight,
        sb.stallAsObstacle ? sb.evidence('stall', j, time) * TRAVERSAL.stallWeight : 0,
      );
    } else {
      near = Math.max(near, surf * TRAVERSAL.surfaceWeight, sb.evidence('contact', j, time) * TRAVERSAL.contactWeight * 0.5);
    }
  }
  let free = Math.max(sb.evidence('passed', i, time), sb.evidence('floor', i, time) * TRAVERSAL.floorWeight);
  // (dev.20) 進めなかった証拠を障害物にしない信念では、動こうとして進めなかった区画を「確かに通れる」から外す (位置の分からない経験として残す)
  if (!sb.stallAsObstacle) free *= 1 - sb.evidence('stall', i, time);
  let passability: Passability;
  let confidence: number;
  if (obstacle >= TRAVERSAL.blocked) {
    passability = 'blocked';
    confidence = obstacle;
  } else if (free < TRAVERSAL.known && obstacle < TRAVERSAL.costly) {
    passability = 'unknown';
    confidence = 1 - Math.max(free, obstacle);
  } else if (obstacle >= TRAVERSAL.costly || near * cap.riskScale >= TRAVERSAL.blocked) {
    passability = 'costly';
    confidence = Math.max(free, obstacle);
  } else {
    passability = 'passable';
    confidence = free * (1 - obstacle);
  }
  const risk = Math.min(1, Math.max(obstacle, 0.5 * near) * cap.riskScale);
  const cost = passability === 'blocked' ? Infinity : 1 + TRAVERSAL.unknownCost * (1 - free) + TRAVERSAL.riskCost * risk;
  const reasons = SPACE_CHANNELS.map((channel) => ({ channel, strength: sb.evidence(channel, i, time) }))
    .filter((r) => r.strength > 0.05)
    .sort((a, b) => b.strength - a.strength);
  return { passability, cost, confidence, obstacle, free, near, reasons };
}

/** 面の高さの説明 (目の高さ・越えられる高さとの関係から。表示用) */
export function surfaceMeaning(height: number, cap: BodyCapabilities): string {
  if (height >= TALL) return '外壁 (越えられない・見通せない)';
  const see = height < cap.eyeHeight ? '見通せる' : '見通せない';
  const step = height <= cap.stepHeight ? '越えられる' : '越えられない';
  return `${see}が${step}面 (高さ ${height.toFixed(2)}m)`;
}

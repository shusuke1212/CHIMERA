import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { BrainContext } from './brain';
import { V02_OPTIONS, type DriveBrainOptions } from './driveBrain';
import type { QLearner } from './learner';
import type { Memory } from './memory';
import type { OptionId } from './options';
import type { Percept } from './perception';

/**
 * 知能のモデル。
 * - v0.1:   エネルギー残量中心のルール (v0.1.1 の知能。比較基準として凍結)
 * - drives: 複数の内部状態にもとづく判断 (v0.2 E1。比較基準として凍結)
 * - r0:     研究用モデル。既定では v0.2 と同一 (指紋で検査)。比較条件 (ablation) を付けて使う
 * - r1:     研究用モデル。R0 + 探索の到着判定の修正だけ (docs/KNOWN_ISSUES.md KI-1)
 */
export type MindModel = 'v0.1' | 'drives' | 'r0' | 'r1';

export const MIND_MODELS: MindModel[] = ['v0.1', 'drives', 'r0', 'r1'];

/** 画面で選べるモデル (r0 は v0.2 と同一なので出さない) */
export const UI_MIND_MODELS: MindModel[] = ['v0.1', 'drives', 'r1'];

export const MIND_MODEL_LABELS: Record<MindModel, string> = {
  'v0.1': 'v0.1 エネルギー中心 (基準)',
  drives: 'v0.2 複数の内部状態',
  r0: 'R0 研究用 (v0.2 と同一)',
  r1: 'R1 v0.2 + 到着判定の修正',
};

export const MIND_MODEL_SHORT: Record<MindModel, string> = { 'v0.1': 'v0.1', drives: 'v0.2', r0: 'R0', r1: 'R1' };

/** 研究用モデルだけで使える比較条件。false にした機能を判断に使わない */
export interface Ablation {
  spatialHistory?: boolean;
  sightingMemory?: boolean;
  siteMemory?: boolean;
  persistence?: boolean;
}

export const ABLATION_KEYS = ['spatialHistory', 'sightingMemory', 'siteMemory', 'persistence'] as const;

export const isResearchModel = (m: MindModel): boolean => m === 'r0' || m === 'r1';

/** モデルと比較条件から、v0.2 系の判断処理の設定を作る */
export function driveOptions(model: MindModel, ablation?: Ablation): DriveBrainOptions {
  if (!isResearchModel(model)) {
    if (ablation && Object.keys(ablation).length > 0) throw new Error(`比較条件 (ablation) は研究用モデルでのみ使えます (知能: ${model})`);
    return { ...V02_OPTIONS };
  }
  const base: DriveBrainOptions = { ...V02_OPTIONS, fixExploreArrival: model === 'r1' };
  for (const k of ABLATION_KEYS) if (ablation?.[k] === false) base[k] = false;
  return base;
}

/** Agent・描画・画面から見た知能の共通部分。v0.1 の Brain と v0.2 の DriveBrain が満たす */
export interface Mind {
  readonly memory: Memory;
  readonly learner: QLearner;
  readonly current: { readonly id: OptionId; readonly target: Vec2 | null } | null;
  readonly lastPercept: Percept | null;
  readonly lastDecision: {
    readonly time: number;
    readonly chosen: OptionId;
    readonly stateKey: string;
    readonly forced: boolean;
    readonly explored: boolean;
    /** v0.2 のみ: 主な動機と選択理由 */
    readonly motive?: string;
    readonly reason?: string;
  } | null;
  readonly optionCounts: Record<OptionId, number>;
  decide(p: Percept, ctx: BrainContext): MotorCommand;
  finish(p: Percept): void;
  addReward(r: number): void;
  onAte(pos: Vec2, foodId: string, time: number): void;
}

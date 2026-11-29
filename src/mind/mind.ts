import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { BrainContext } from './brain';
import type { QLearner } from './learner';
import type { Memory } from './memory';
import type { OptionId } from './options';
import type { Percept } from './perception';

/**
 * 知能のモデル。
 * - v0.1:   エネルギー残量中心のルール (v0.1.1 の知能。比較基準として変更しない)
 * - drives: 複数の内部状態 (エネルギー・空腹度・疲労度・好奇心) にもとづく判断 (v0.2 E1)
 */
export type MindModel = 'v0.1' | 'drives';

export const MIND_MODELS: MindModel[] = ['v0.1', 'drives'];

export const MIND_MODEL_LABELS: Record<MindModel, string> = {
  'v0.1': 'v0.1 エネルギー中心 (基準)',
  drives: 'v0.2 複数の内部状態',
};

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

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
 * - b1:     研究用モデル。R1 + 頭部と注意 (docs/DESIGN_BODY.md §2)。頭を正面に固定すると R1 と同一 (指紋で検査)。C 系の比較基準として凍結
 * - c1:     研究用モデル。B1 + 目的の保持と、変更・放棄の判断 (docs/DESIGN_COORDINATION.md §3)。目的の保持を外すと B1 と同一 (指紋で検査)
 * - c2a:    研究用モデル。C1 + 空間の特徴の信念と、身体と空間の関係の評価 (§4.3)。推定・表示・観察だけで、挙動は C1 と同一 (指紋で検査)
 * - c2b1:   研究用モデル。C2a + 運動の単位の期待・結果・3 つの成果の観察 (§4.11)。観察だけで、挙動は C2a と同一 (指紋で検査)
 * - af3:    研究用モデル (AF 系、docs/DESIGN_AFFORDANCE.md)。知覚から身体的に可能な行動の候補を作り、
 *           内部状態・情報の価値・活動の負担・継続性で選ぶ。前のモデルとの挙動の同一性は求めない独立したモデル
 * - afr:    研究用モデル (AF 系の再設計、docs/DESIGN_AFR.md)。内部状態の全体のずれを減らす見込みで、身体的に可能な行動の候補を選ぶ研究仮説
 * - random: AF-3 の比較対象のランダムウォーク (知覚・記憶・内部状態を行動の選択に使わない)
 */
export type MindModel = 'v0.1' | 'drives' | 'r0' | 'r1' | 'b1' | 'c1' | 'c2a' | 'c2b1' | 'af3' | 'afr' | 'random';

export const MIND_MODELS: MindModel[] = ['v0.1', 'drives', 'r0', 'r1', 'b1', 'c1', 'c2a', 'c2b1', 'af3', 'afr', 'random'];

/** 画面で選べるモデル (r0 は v0.2 と同一なので出さない) */
export const UI_MIND_MODELS: MindModel[] = ['v0.1', 'drives', 'r1', 'b1', 'c1', 'c2a', 'c2b1', 'af3', 'afr', 'random'];

export const MIND_MODEL_LABELS: Record<MindModel, string> = {
  'v0.1': 'v0.1 エネルギー中心 (基準)',
  drives: 'v0.2 複数の内部状態',
  r0: 'R0 研究用 (v0.2 と同一)',
  r1: 'R1 v0.2 + 到着判定の修正',
  b1: 'B1 R1 + 頭部と注意',
  c1: 'C1 B1 + 目的の保持',
  c2a: 'C2a C1 + 空間の推定 (挙動は C1 と同じ)',
  c2b1: 'C2b-1 C2a + 運動の予測と結果の観察 (挙動は C1 と同じ)',
  af3: 'AF-3 身体的に可能な行動の候補と評価 (研究用)',
  afr: 'afr 内部状態のずれを減らす見込みで選ぶ (研究仮説)',
  random: 'ランダムウォーク (AF 系の比較対象)',
};

export const MIND_MODEL_SHORT: Record<MindModel, string> = {
  'v0.1': 'v0.1',
  drives: 'v0.2',
  r0: 'R0',
  r1: 'R1',
  b1: 'B1',
  c1: 'C1',
  c2a: 'C2a',
  c2b1: 'C2b-1',
  af3: 'AF-3',
  afr: 'afr',
  random: 'ランダム',
};

/** 研究用モデルだけで使える比較条件。false にした機能を判断に使わない */
export interface Ablation {
  spatialHistory?: boolean;
  sightingMemory?: boolean;
  siteMemory?: boolean;
  persistence?: boolean;
  /** (B1・C1) false: 頭を正面に固定する */
  head?: boolean;
  /** (C1 のみ) false: 目的の保持を外す (B1 と同一) */
  goalRetention?: boolean;
  /** (C1 のみ) false: 運動の失敗の経験を目的の評価に入れない */
  motorFailure?: boolean;
  /** (C2a のみ) false: 空間の特徴の信念と評価を持たない (= C1) */
  spaceBelief?: boolean;
  /** (C2b-1 のみ) false: 運動の単位の観察をしない (= C2a) */
  motorEpisodes?: boolean;
}

export const ABLATION_KEYS = ['spatialHistory', 'sightingMemory', 'siteMemory', 'persistence', 'head', 'goalRetention', 'motorFailure', 'spaceBelief', 'motorEpisodes'] as const;

export const ABLATION_LABELS: Record<(typeof ABLATION_KEYS)[number], string> = {
  spatialHistory: '探索履歴なし',
  sightingMemory: '目撃の記憶なし',
  siteMemory: '食べた場所の記憶なし',
  persistence: '継続ボーナスなし',
  head: '頭を正面に固定',
  goalRetention: '目的の保持なし',
  motorFailure: '運動の失敗を評価に入れない',
  spaceBelief: '空間の推定なし',
  motorEpisodes: '運動の単位の観察なし',
};

export const isResearchModel = (m: MindModel): boolean => m === 'r0' || m === 'r1' || m === 'b1' || m === 'c1' || m === 'c2a' || m === 'c2b1';

/** (AF-3) アフォーダンス主体のモデル。比較条件は持たない */
export const isAfModel = (m: MindModel): boolean => m === 'af3' || m === 'afr';

/** 頭部と注意を持つモデル (B1 と、その上に積む C 系) */
export const hasHead = (m: MindModel): boolean => m === 'b1' || m === 'c1' || m === 'c2a' || m === 'c2b1';

/** 目的を運動とは別に保持するモデル (C1 と、その上に積む C 系) */
export const hasGoals = (m: MindModel): boolean => m === 'c1' || m === 'c2a' || m === 'c2b1';

/** 空間の特徴の信念を持つモデル (C2a と、その上に積む C 系) */
export const hasSpace = (m: MindModel): boolean => m === 'c2a' || m === 'c2b1';

/** モデルと比較条件から、v0.2 系の判断処理の設定を作る */
export function driveOptions(model: MindModel, ablation?: Ablation): DriveBrainOptions {
  if (!isResearchModel(model)) {
    if (ablation && Object.keys(ablation).length > 0) throw new Error(`比較条件 (ablation) は研究用モデルでのみ使えます (知能: ${model})`);
    return { ...V02_OPTIONS };
  }
  if (!hasHead(model) && ablation?.head !== undefined) throw new Error(`比較条件「頭を正面に固定」は B1・C1 でのみ使えます (知能: ${model})`);
  if (!hasGoals(model) && (ablation?.goalRetention !== undefined || ablation?.motorFailure !== undefined)) {
    throw new Error(`比較条件「目的の保持なし」「運動の失敗を評価に入れない」は C1・C2a でのみ使えます (知能: ${model})`);
  }
  if (!hasSpace(model) && ablation?.spaceBelief !== undefined) throw new Error(`比較条件「空間の推定なし」は C2a・C2b-1 でのみ使えます (知能: ${model})`);
  if (model !== 'c2b1' && ablation?.motorEpisodes !== undefined) throw new Error(`比較条件「運動の単位の観察なし」は C2b-1 でのみ使えます (知能: ${model})`);
  const b1 = hasHead(model);
  const c1 = hasGoals(model);
  const base: DriveBrainOptions = {
    ...V02_OPTIONS,
    fixExploreArrival: model === 'r1' || b1,
    spatialKnowledge: b1,
    headAttention: b1 && ablation?.head !== false,
    goalRetention: c1 && ablation?.goalRetention !== false,
    motorFailure: c1 && ablation?.goalRetention !== false && ablation?.motorFailure !== false,
    spaceBelief: hasSpace(model) && ablation?.goalRetention !== false && ablation?.spaceBelief !== false,
    motorEpisodes: model === 'c2b1' && ablation?.goalRetention !== false && ablation?.spaceBelief !== false && ablation?.motorEpisodes !== false,
  };
  for (const k of ['spatialHistory', 'sightingMemory', 'siteMemory', 'persistence'] as const) if (ablation?.[k] === false) base[k] = false;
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

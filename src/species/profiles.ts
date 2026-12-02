import type { Species } from '../core/types';
import type { DriveParams } from '../mind/drives';

export interface BodyParams {
  radius: number;
  walkSpeed: number;
  runSpeed: number;
  /** rad/s */
  turnRate: number;
  accel: number;
  /** (B1) 頭を体の正面から左右に回せる範囲 (rad)。この範囲を超える方向は体ごと回らないと見えない */
  headRange: number;
  /** (B1) 頭を回す速さ (rad/s)。体を回すより速い */
  headTurnRate: number;
  /**
   * (C2a) 越えられる段差の高さ (m)。今の身体には段差を越える運動が無いので両種とも 0。
   * 身体能力の記述として持つだけで、身体の動き (src/body/) は使わない。空間の評価が「自分には越えられるか」を判断するのに使う
   */
  stepHeight: number;
  /**
   * (AF-1) 後退の速さ (m/s)。move の命令で負の速さを出したときの上限。既存の命令 (goto など) は後退しないので使わない。
   * 値は身体能力の記述としての仮置き (歩く速さの約 0.4 倍)。種の行動を調整するための値ではない
   */
  backSpeed: number;
}

export interface SenseParams {
  visionRange: number;
  fovDeg: number;
  /** 匂いの減衰距離 (大きいほど遠くの餌を嗅げる) */
  smellRange: number;
  smellSensitivity: number;
  /** 感覚ノイズの標準偏差 (位置推定、m) */
  noise: number;
  /** (B0) 目の高さ (m)。これより低い障害物の向こうは、視線が越えれば見える */
  eyeHeight: number;
}

export interface PhysiologyParams {
  maxEnergy: number;
  startEnergy: number;
  /** 何もしなくても毎秒消費するエネルギー */
  metabolism: number;
  /** 移動距離 1m あたりの消費 */
  moveCost: number;
}

/** 生得的な傾向。ルール層の重みとして使われる (学習対象ではない)。 */
export interface MindParams {
  workingMemorySeconds: number;
  curiosity: number;
  scentBias: number;
  scanBias: number;
  learningRate: number;
  discount: number;
  epsilon: number;
}

export interface SpeciesProfile {
  species: Species;
  label: string;
  body: BodyParams;
  senses: SenseParams;
  physiology: PhysiologyParams;
  /** v0.1 の知能が使う生得的傾向 */
  mind: MindParams;
  /** v0.2 の知能 (複数の内部状態) が使う増減の速さ。v0.1 では使わない */
  drives: DriveParams;
}

/** 内部状態の共通の初期値。種ごとの違いは下で上書きする (数値は仮置き) */
const BASE_DRIVES: DriveParams = {
  hungerOnset: 0.85,
  hungerMax: 0.2,
  satietyPerFood: 0.6,
  satietyTau: 45,
  fatiguePerMeter: 0.005,
  fatigueRunMul: 2,
  fatigueAwake: 0.002,
  fatigueRecovery: 0.03,
  curiosityRise: 0.012,
  curiosityNovelPlace: 0.012,
  curiosityNewObject: 0.08,
  curiosityScan: 0.06,
  initialFatigue: 0.2,
  initialCuriosity: 0.6,
};

/**
 * v0.1 の種プロファイル。値は実在動物の厳密な再現ではなく、
 * 「視覚・記憶寄りのサル型」と「嗅覚・瞬発力寄りのネコ型」という対比を作るための仮置き。
 */
export const PROFILES: Record<Species, SpeciesProfile> = {
  monkey: {
    species: 'monkey',
    label: 'サル型',
    // 頭部 (B1): ±110°、体の旋回の 2 倍の速さ (仮置き)
    body: { radius: 0.35, walkSpeed: 1.6, runSpeed: 3.2, turnRate: 3.5, accel: 6, headRange: (110 * Math.PI) / 180, headTurnRate: 7.0, stepHeight: 0, backSpeed: 0.65 },
    senses: { visionRange: 12, fovDeg: 160, smellRange: 2.5, smellSensitivity: 0.6, noise: 0.15, eyeHeight: 0.8 },
    physiology: { maxEnergy: 100, startEnergy: 70, metabolism: 0.4, moveCost: 0.25 },
    mind: {
      workingMemorySeconds: 40,
      curiosity: 1.2,
      scentBias: 0.6,
      scanBias: 1.3,
      learningRate: 0.15,
      discount: 0.9,
      epsilon: 0.1,
    },
    // サル型: 好奇心が上がりやすい
    drives: { ...BASE_DRIVES, curiosityRise: 0.014 },
  },
  cat: {
    species: 'cat',
    label: 'ネコ型',
    // 頭部 (B1): ±90°、体の旋回の 2 倍の速さ (仮置き)
    body: { radius: 0.3, walkSpeed: 1.4, runSpeed: 4.2, turnRate: 4.5, accel: 9, headRange: (90 * Math.PI) / 180, headTurnRate: 9.0, stepHeight: 0, backSpeed: 0.55 },
    senses: { visionRange: 9, fovDeg: 200, smellRange: 6, smellSensitivity: 1.4, noise: 0.25, eyeHeight: 0.45 },
    physiology: { maxEnergy: 100, startEnergy: 70, metabolism: 0.35, moveCost: 0.22 },
    mind: {
      workingMemorySeconds: 20,
      curiosity: 0.9,
      scentBias: 1.5,
      scanBias: 0.8,
      learningRate: 0.15,
      discount: 0.9,
      epsilon: 0.1,
    },
    // ネコ型: 疲れにくいが、回復には長い休息が要る。好奇心は上がりにくい
    drives: { ...BASE_DRIVES, fatiguePerMeter: 0.0045, fatigueRecovery: 0.022, curiosityRise: 0.01 },
  },
};

/**
 * (AF) 研究用の生理条件 (docs/DESIGN_AFFORDANCE.md §9.4)。実験条件として選ぶ。
 * エネルギーの消費量 (代謝・休息中の代謝・移動) に、全種・全活動状態で共通の倍率を掛けるだけで、
 * 種ごとの生理の差と、活動・停止・休息の消費の比は保つ。開始エネルギー・空腹や疲労の式の定数は変えない。
 * 倍率は研究用の仮置きで、生物らしい代謝の正解として決めた値ではない。
 */
export interface PhysiologyCondition {
  id: string;
  /** エネルギー消費の倍率 (1 = 現行) */
  energyCostScale: number;
}

export const PHYSIOLOGY_CONDITIONS: readonly PhysiologyCondition[] = [
  { id: 'P0', energyCostScale: 1 },
  { id: 'P1', energyCostScale: 0.25 },
];

export const PHYSIOLOGY_LABELS: Record<string, string> = {
  P0: 'P0 現行',
  P1: 'P1 消費 0.25 倍 (研究用)',
};

/** 既定 (省略時) は P0 = 現行 */
export const DEFAULT_PHYSIOLOGY: PhysiologyCondition = PHYSIOLOGY_CONDITIONS[0];

import type { Species } from '../core/types';

export interface BodyParams {
  radius: number;
  walkSpeed: number;
  runSpeed: number;
  /** rad/s */
  turnRate: number;
  accel: number;
}

export interface SenseParams {
  visionRange: number;
  fovDeg: number;
  /** 匂いの減衰距離 (大きいほど遠くの餌を嗅げる) */
  smellRange: number;
  smellSensitivity: number;
  /** 感覚ノイズの標準偏差 (位置推定、m) */
  noise: number;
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
  mind: MindParams;
}

/**
 * v0.1 の種プロファイル。値は実在動物の厳密な再現ではなく、
 * 「視覚・記憶寄りのサル型」と「嗅覚・瞬発力寄りのネコ型」という対比を作るための仮置き。
 */
export const PROFILES: Record<Species, SpeciesProfile> = {
  monkey: {
    species: 'monkey',
    label: 'サル型',
    body: { radius: 0.35, walkSpeed: 1.6, runSpeed: 3.2, turnRate: 3.5, accel: 6 },
    senses: { visionRange: 12, fovDeg: 160, smellRange: 2.5, smellSensitivity: 0.6, noise: 0.15 },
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
  },
  cat: {
    species: 'cat',
    label: 'ネコ型',
    body: { radius: 0.3, walkSpeed: 1.4, runSpeed: 4.2, turnRate: 4.5, accel: 9 },
    senses: { visionRange: 9, fovDeg: 200, smellRange: 6, smellSensitivity: 1.4, noise: 0.25 },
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
  },
};

import type { Rng } from '../core/rng';

export interface LearnerParams {
  alpha: number;
  gamma: number;
  epsilon: number;
}

export interface LearnerSnapshot {
  nActions: number;
  params: LearnerParams;
  updates: number;
  q: Record<string, number[]>;
}

/**
 * 「選択肢 (option)」レベルの表形式 Q 学習 (セミマルコフ決定過程)。
 * 選択肢は複数ステップ続くので、割引は経過秒数 tau に応じて gamma^tau で行う。
 */
export class QLearner {
  readonly q = new Map<string, number[]>();
  updates = 0;

  constructor(
    readonly nActions: number,
    readonly params: LearnerParams,
  ) {}

  values(state: string): number[] {
    let row = this.q.get(state);
    if (!row) {
      row = new Array(this.nActions).fill(0);
      this.q.set(state, row);
    }
    return row;
  }

  maxValue(state: string, mask: boolean[]): number {
    const row = this.values(state);
    let m = -Infinity;
    for (let i = 0; i < row.length; i++) if (mask[i] && row[i] > m) m = row[i];
    return m === -Infinity ? 0 : m;
  }

  /**
   * ルール層のスコアと学習した Q 値を合成して選ぶ。
   * score = ruleWeight * rule + qWeight * Q。epsilon の確率で利用可能な選択肢からランダム。
   */
  choose(
    state: string,
    ruleScores: number[],
    mask: boolean[],
    weights: { rule: number; q: number; epsilon: number },
    rng: Rng,
  ): { index: number; scores: number[]; explored: boolean } {
    const row = this.values(state);
    const scores = ruleScores.map((r, i) => (mask[i] ? weights.rule * r + weights.q * row[i] : -Infinity));
    const avail = mask.map((m, i) => (m ? i : -1)).filter((i) => i >= 0);
    if (avail.length === 0) return { index: 0, scores, explored: false };
    if (rng.chance(weights.epsilon)) return { index: avail[rng.int(avail.length)], scores, explored: true };
    let best = avail[0];
    for (const i of avail) {
      // 同点時の偏りを避けるための微小ノイズ
      if (scores[i] + rng.next() * 1e-6 > scores[best]) best = i;
    }
    return { index: best, scores, explored: false };
  }

  update(state: string, action: number, reward: number, next: string, nextMask: boolean[], tau: number): number {
    const row = this.values(state);
    const target = reward + Math.pow(this.params.gamma, tau) * this.maxValue(next, nextMask);
    const td = target - row[action];
    row[action] += this.params.alpha * td;
    this.updates++;
    return td;
  }

  toJSON(): LearnerSnapshot {
    return { nActions: this.nActions, params: this.params, updates: this.updates, q: Object.fromEntries(this.q) };
  }

  static fromJSON(s: LearnerSnapshot): QLearner {
    const l = new QLearner(s.nActions, s.params);
    l.updates = s.updates;
    for (const [k, row] of Object.entries(s.q)) l.q.set(k, [...row]);
    return l;
  }
}

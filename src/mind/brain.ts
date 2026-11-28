import { add, dist, fromAngle, scale } from '../core/math';
import type { Rng } from '../core/rng';
import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { SpeciesProfile } from '../species/profiles';
import { QLearner } from './learner';
import { Memory } from './memory';
import { OPTION_IDS, OPTION_INDEX, OPTION_TIMEOUT, type OptionId } from './options';
import type { Percept } from './perception';

/**
 * - hybrid:    ルール層 + 経験学習 (既定)
 * - rule-only: ルール層のみ。学習しない (対照条件)
 * - learn-only: 学習した Q 値のみで選ぶ (ルール層の重み 0)
 */
export type MindMode = 'hybrid' | 'rule-only' | 'learn-only';

export const MIND_MODES: MindMode[] = ['hybrid', 'rule-only', 'learn-only'];

const MODE_WEIGHTS: Record<MindMode, { rule: number; q: number; learn: boolean }> = {
  hybrid: { rule: 1, q: 0.4, learn: true },
  'rule-only': { rule: 1, q: 0, learn: false },
  'learn-only': { rule: 0, q: 1, learn: true },
};

export interface ActiveOption {
  id: OptionId;
  stateKey: string;
  start: number;
  reward: number;
  target: Vec2 | null;
  targetId: string | null;
  scanDir: 1 | -1;
  explored: boolean;
}

export interface Decision {
  time: number;
  stateKey: string;
  chosen: OptionId;
  ruleScores: number[];
  qValues: number[];
  scores: number[];
  mask: boolean[];
  explored: boolean;
  forced: boolean;
}

/** 観測可能な環境側の情報 (世界の真の状態ではなく、可否判定だけを渡す) */
export interface BrainContext {
  canSee: (p: Vec2) => boolean;
  isFree: (p: Vec2) => boolean;
  rng: Rng;
}

export class Brain {
  readonly memory: Memory;
  current: ActiveOption | null = null;
  lastDecision: Decision | null = null;
  lastPercept: Percept | null = null;
  readonly optionCounts: Record<OptionId, number> = Object.fromEntries(OPTION_IDS.map((id) => [id, 0])) as Record<
    OptionId,
    number
  >;

  constructor(
    readonly profile: SpeciesProfile,
    readonly mode: MindMode,
    readonly learner: QLearner,
    world: { width: number; depth: number },
  ) {
    this.memory = new Memory(world.width, world.depth, profile.mind.workingMemorySeconds);
  }

  static createLearner(profile: SpeciesProfile): QLearner {
    return new QLearner(OPTION_IDS.length, {
      alpha: profile.mind.learningRate,
      gamma: profile.mind.discount,
      epsilon: profile.mind.epsilon,
    });
  }

  /** 状態の離散化 (学習器から見える世界)。研究で最もいじる場所の一つ。 */
  stateKey(p: Percept): string {
    const e = p.energy01 < 0.3 ? 0 : p.energy01 < 0.7 ? 1 : 2;
    const vis = p.visible.some((o) => o.kind === 'food') ? 1 : 0;
    const wm = this.memory.nearestRememberedFood(p.pos) ? 1 : 0;
    const s = p.smell.bearing === null ? 0 : p.smell.intensity < 0.3 ? 1 : 2;
    const site = this.memory.bestFoodSite(p.pos) ? 1 : 0;
    return `e${e}|v${vis}|m${wm}|s${s}|k${site}`;
  }

  availability(p: Percept): boolean[] {
    const avail: Record<OptionId, boolean> = {
      eat_visible: p.visible.some((o) => o.kind === 'food'),
      recall_food: this.memory.nearestRememberedFood(p.pos) !== null,
      forage_site: this.memory.bestFoodSite(p.pos) !== null,
      follow_scent: p.smell.bearing !== null,
      explore: true,
      scan: true,
      rest: true,
    };
    return OPTION_IDS.map((id) => avail[id]);
  }

  /** 生得的なルール層。種の傾向 (MindParams) で重み付けされる。 */
  ruleScores(p: Percept): number[] {
    const h = 1 - p.energy01;
    const m = this.profile.mind;
    const s: Record<OptionId, number> = {
      eat_visible: 1.0 + h,
      recall_food: 0.5 + 0.6 * h,
      forage_site: 0.3 + 0.6 * h,
      follow_scent: (0.2 + 0.6 * h) * m.scentBias,
      explore: 0.1 + 0.35 * m.curiosity,
      scan: 0.25 * m.scanBias,
      rest: 0.6 * (1 - h) * (1 - h),
    };
    return OPTION_IDS.map((id) => s[id]);
  }

  addReward(r: number): void {
    if (this.current) this.current.reward += r;
  }

  onAte(pos: Vec2, foodId: string, time: number): void {
    this.memory.recordFood(pos, time);
    this.memory.forget(foodId);
  }

  decide(p: Percept, ctx: BrainContext): MotorCommand {
    this.lastPercept = p;
    this.memory.observe(p, ctx.canSee);

    if (this.current && this.shouldTerminate(this.current, p)) this.finish(p);
    if (!this.current) this.select(p, ctx);
    return this.act(this.current!, p);
  }

  /** 選択中の選択肢を終了し、学習器を更新する */
  finish(p: Percept): void {
    const cur = this.current;
    if (!cur) return;
    this.current = null;
    if (!MODE_WEIGHTS[this.mode].learn) return;
    const tau = Math.max(p.time - cur.start, p.dt);
    const next = this.stateKey(p);
    this.learner.update(cur.stateKey, OPTION_INDEX[cur.id], cur.reward, next, this.availability(p), tau);
  }

  private select(p: Percept, ctx: BrainContext): void {
    const w = MODE_WEIGHTS[this.mode];
    const stateKey = this.stateKey(p);
    const mask = this.availability(p);
    const rules = this.ruleScores(p);
    let index: number;
    let scores: number[];
    let explored = false;
    let forced = false;

    // 反射的ルール: 空腹時に餌が見えたら必ず向かう
    if (w.rule > 0 && p.energy01 < 0.2 && mask[OPTION_INDEX.eat_visible]) {
      index = OPTION_INDEX.eat_visible;
      scores = rules;
      forced = true;
    } else {
      const epsilon = w.learn ? this.learner.params.epsilon : 0;
      const r = this.learner.choose(stateKey, rules, mask, { rule: w.rule, q: w.q, epsilon }, ctx.rng);
      index = r.index;
      scores = r.scores;
      explored = r.explored;
    }

    const id = OPTION_IDS[index];
    this.optionCounts[id]++;
    this.current = {
      id,
      stateKey,
      start: p.time,
      reward: 0,
      target: null,
      targetId: null,
      scanDir: ctx.rng.chance(0.5) ? 1 : -1,
      explored,
    };
    this.initTarget(this.current, p, ctx);
    this.lastDecision = {
      time: p.time,
      stateKey,
      chosen: id,
      ruleScores: rules,
      qValues: [...this.learner.values(stateKey)],
      scores,
      mask,
      explored,
      forced,
    };
  }

  private initTarget(o: ActiveOption, p: Percept, ctx: BrainContext): void {
    switch (o.id) {
      case 'recall_food': {
        const e = this.memory.nearestRememberedFood(p.pos);
        o.target = e?.pos ?? null;
        o.targetId = e?.id ?? null;
        break;
      }
      case 'forage_site':
        o.target = this.memory.bestFoodSite(p.pos)?.pos ?? null;
        break;
      case 'explore':
        o.target = this.memory.novelTarget(p.pos, p.heading, ctx.rng, ctx.isFree);
        break;
      default:
        break;
    }
  }

  private nearestVisibleFood(p: Percept) {
    let best = null;
    for (const o of p.visible) if (o.kind === 'food' && (!best || o.distance < best.distance)) best = o;
    return best;
  }

  private shouldTerminate(o: ActiveOption, p: Percept): boolean {
    const elapsed = p.time - o.start;
    if (elapsed >= OPTION_TIMEOUT[o.id]) return true;
    if (p.stuck) return true;
    const foodVisible = p.visible.some((x) => x.kind === 'food');
    switch (o.id) {
      case 'eat_visible':
        return !foodVisible;
      case 'recall_food':
        return foodVisible || p.arrived || o.targetId === null || !this.memory.working.has(o.targetId);
      case 'forage_site':
        if (p.arrived && !foodVisible && o.target) this.memory.devalueSite(o.target, p.time);
        return foodVisible || p.arrived || o.target === null;
      case 'follow_scent':
        return foodVisible || p.smell.bearing === null;
      case 'explore':
        return foodVisible || p.arrived;
      case 'scan':
        return elapsed > 0.3 && foodVisible;
      case 'rest':
        return foodVisible && p.energy01 < 0.6;
    }
  }

  private act(o: ActiveOption, p: Percept): MotorCommand {
    const hungry = p.energy01 < 0.5;
    switch (o.id) {
      case 'eat_visible': {
        const f = this.nearestVisibleFood(p);
        if (!f) return { kind: 'idle' };
        o.target = f.pos;
        o.targetId = f.id;
        return { kind: 'goto', target: f.pos, gait: hungry || f.distance > 5 ? 'run' : 'walk' };
      }
      case 'follow_scent': {
        const b = p.smell.bearing ?? 0;
        o.target = add(p.pos, scale(fromAngle(p.heading + b), 2.5));
        return { kind: 'goto', target: o.target, gait: 'walk' };
      }
      case 'recall_food':
      case 'forage_site':
      case 'explore':
        if (!o.target) return { kind: 'idle' };
        if (o.id === 'explore' && dist(p.pos, o.target) < 0.5) return { kind: 'idle' };
        return { kind: 'goto', target: o.target, gait: o.id === 'recall_food' && hungry ? 'run' : 'walk' };
      case 'scan':
        return { kind: 'turn', direction: o.scanDir };
      case 'rest':
        return { kind: 'idle' };
    }
  }
}

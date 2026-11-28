import { dist } from '../core/math';
import type { Rng } from '../core/rng';
import type { Species, Vec2 } from '../core/types';
import { Body } from '../body/body';
import { Brain, type MindMode } from '../mind/brain';
import type { QLearner } from '../mind/learner';
import type { EpisodeType } from '../mind/memory';
import type { OptionId } from '../mind/options';
import { inView, perceive, type OtherAgentView, type Percept } from '../mind/perception';
import type { SpeciesProfile } from '../species/profiles';
import type { World } from '../world/world';

export interface AgentStats {
  foodEaten: number;
  firstFoodTime: number | null;
  deathTime: number | null;
}

/**
 * 観察用イベント。pos は「動物が認識した位置 (推定)」で、真の位置ではない。
 * ただし ate / exhausted は身体に起きた事実なので真の位置。
 */
export type AgentEvent =
  | { type: 'ate'; agentId: string; foodId: number; energy: number; pos: Vec2 }
  | { type: 'exhausted'; agentId: string; pos: Vec2 }
  | { type: 'seen'; agentId: string; targetId: string; pos: Vec2 }
  | { type: 'lost'; agentId: string; targetId: string; pos: Vec2 }
  | { type: 'action'; agentId: string; action: OptionId; stateKey: string; forced: boolean; explored: boolean }
  | { type: 'memory'; agentId: string; kind: EpisodeType; pos: Vec2 };

const EAT_REACH = 0.4;
/** 報酬 = エネルギー変化量 (最大値で正規化) × このスケール */
const REWARD_SCALE = 10;

/**
 * 1個体 = 身体 (Body, 事前実装) + 心 (Brain, 研究対象) + 生理 (エネルギー)。
 * 1ステップは「知覚 → 記憶更新・行動選択 → 運動 → 摂食反射 → 代謝」の順。
 */
export class Agent {
  readonly body: Body;
  readonly brain: Brain;
  energy: number;
  alive = true;
  readonly stats: AgentStats = { foodEaten: 0, firstFoodTime: null, deathTime: null };
  /** 嗅覚を使うか (v0.1 の初回範囲では既定で OFF) */
  smell = false;
  private seenTargets = new Map<string, Vec2>();
  private lastDecisionTime = -1;
  private episodeCount = 0;

  constructor(
    readonly id: string,
    readonly profile: SpeciesProfile,
    pos: Vec2,
    heading: number,
    mode: MindMode,
    learner: QLearner,
    world: World,
  ) {
    this.body = new Body(profile.body, pos, heading);
    this.brain = new Brain(profile, mode, learner, world.cfg);
    this.energy = profile.physiology.startEnergy;
  }

  get species(): Species {
    return this.profile.species;
  }

  get energy01(): number {
    return this.energy / this.profile.physiology.maxEnergy;
  }

  view(): OtherAgentView {
    return { id: this.id, species: this.species, pos: this.body.pos };
  }

  step(dt: number, time: number, world: World, others: OtherAgentView[], rng: Rng, emit: (e: AgentEvent) => void): void {
    if (!this.alive) return;
    const senses = this.profile.senses;
    const self = { pos: this.body.pos, heading: this.body.heading };
    const raw = perceive(self, senses, world, others, rng);
    if (!this.smell) raw.smell = { intensity: 0, bearing: null };
    const percept: Percept = {
      ...raw,
      time,
      dt,
      energy01: this.energy01,
      blocked: this.body.blockedAhead,
      stuck: this.body.stuck,
      arrived: this.body.arrived,
    };

    const cmd = this.brain.decide(percept, {
      canSee: (p) => inView({ pos: this.body.pos, heading: this.body.heading }, senses, world, p),
      isFree: (p) => world.isFree(p, this.body.radius),
      rng,
    });
    this.emitObservations(percept, emit);
    this.body.command(cmd);
    this.body.step(dt, world);

    const before = this.energy;
    // 摂食は反射 (運動系と同じく事前実装): 届く距離の餌は自動で食べる
    for (const f of world.food) {
      if (!f.active || dist(f.pos, this.body.pos) > this.body.radius + EAT_REACH) continue;
      const gained = world.consume(f);
      this.energy = Math.min(this.profile.physiology.maxEnergy, this.energy + gained);
      this.stats.foodEaten++;
      this.stats.firstFoodTime ??= time;
      this.brain.onAte(f.pos, `food:${f.id}`, time);
      this.seenTargets.delete(`food:${f.id}`);
      emit({ type: 'ate', agentId: this.id, foodId: f.id, energy: gained, pos: { ...f.pos } });
    }

    const ph = this.profile.physiology;
    const resting = this.brain.current?.id === 'rest';
    const gaitMul = this.body.gait === 'run' ? 1.6 : 1;
    this.energy -= ph.metabolism * dt * (resting ? 0.5 : 1) + ph.moveCost * this.body.lastStepDistance * gaitMul;
    this.brain.addReward(((this.energy - before) / ph.maxEnergy) * REWARD_SCALE);

    if (this.energy <= 0) {
      this.energy = 0;
      this.alive = false;
      this.stats.deathTime = time;
      this.brain.finish({ ...percept, time: time + dt, energy01: 0 });
      emit({ type: 'exhausted', agentId: this.id, pos: { ...this.body.pos } });
    }
  }

  /** 知覚・行動選択・記憶の変化をイベントとして記録する (観察画面用) */
  private emitObservations(p: Percept, emit: (e: AgentEvent) => void): void {
    const now = new Map<string, Vec2>();
    for (const o of p.visible) if (o.kind === 'food') now.set(o.id, o.pos);
    for (const [id, pos] of now) {
      if (!this.seenTargets.has(id)) emit({ type: 'seen', agentId: this.id, targetId: id, pos: { ...pos } });
    }
    for (const [id, pos] of this.seenTargets) {
      if (!now.has(id)) emit({ type: 'lost', agentId: this.id, targetId: id, pos: { ...pos } });
    }
    this.seenTargets = now;

    const d = this.brain.lastDecision;
    if (d && d.time !== this.lastDecisionTime) {
      this.lastDecisionTime = d.time;
      emit({ type: 'action', agentId: this.id, action: d.chosen, stateKey: d.stateKey, forced: d.forced, explored: d.explored });
    }
    const mem = this.brain.memory;
    const fresh = mem.episodeTotal - this.episodeCount;
    for (const e of fresh > 0 ? mem.episodes.slice(-fresh) : []) {
      if (e.type !== 'ate') emit({ type: 'memory', agentId: this.id, kind: e.type, pos: { ...e.pos } });
    }
    this.episodeCount = mem.episodeTotal;
  }
}

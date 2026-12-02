import { dist, wrapAngle } from '../core/math';
import type { Rng } from '../core/rng';
import type { Species, Vec2 } from '../core/types';
import { Body } from '../body/body';
import type { BodySense } from '../body/reflex';
import { Brain, type MindMode } from '../mind/brain';
import { DriveBrain } from '../mind/driveBrain';
import { GoalBrain } from '../mind/goalBrain';
import { AfBrain } from '../mind/afBrain';
import { AfrBrain } from '../mind/afrBrain';
import { RandomWalkBrain } from '../mind/randomWalkBrain';
import { driveOptions, type Ablation, type Mind, type MindModel } from '../mind/mind';
import type { QLearner } from '../mind/learner';
import type { EpisodeType } from '../mind/memory';
import { OPTION_IDS, type OptionId } from '../mind/options';
import { depthRays, groundView, inView, perceive, surfaceScan, type OtherAgentView, type Percept, type SurfaceScan } from '../mind/perception';
import type { SenseParams, SpeciesProfile } from '../species/profiles';
import { GazeObserver } from '../sim/gaze';
import { GoalObserver } from '../sim/goals';
import { SpaceObserver } from '../sim/space';
import { EpisodeObserver } from '../sim/episodes';
import { ActionObserver, type EndReason } from '../sim/observer';
import { RelationObserver } from '../sim/relations';
import { SurveyObserver } from '../sim/survey';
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
  | {
      type: 'action';
      agentId: string;
      action: OptionId;
      stateKey: string;
      forced: boolean;
      explored: boolean;
      /** v0.2 の知能のみ: 主な動機と選択理由 */
      motive?: string;
      reason?: string;
    }
  | { type: 'memory'; agentId: string; kind: EpisodeType; pos: Vec2 }
  /** v0.2.0-dev.3 で追加: 行動の終了 (終了理由・継続時間・実際に移動していた時間) */
  | { type: 'action-end'; agentId: string; action: OptionId; reason: EndReason; duration: number; moving: number; motive?: string };

const EAT_REACH = 0.4;
/** (C2a) 足元の区画を細かく見る距離 (m) */
const FLOOR_RANGE = 6;
/** 報酬 = エネルギー変化量 (最大値で正規化) × このスケール */
const REWARD_SCALE = 10;

/**
 * 1個体 = 身体 (Body, 事前実装) + 心 (Brain, 研究対象) + 生理 (エネルギー)。
 * 1ステップは「知覚 → 記憶更新・行動選択 → 運動 → 摂食反射 → 代謝」の順。
 */
export class Agent {
  readonly body: Body;
  readonly brain: Mind;
  /** 行動の観察 (判断には影響しない) */
  readonly observer: ActionObserver;
  /** (B0) 個体と環境の物理的な関係の観察 (真の世界を使う観察側。判断には影響しない) */
  readonly relations: RelationObserver;
  /** (B1) 頭部と視線の観察 (判断には影響しない) */
  readonly gaze: GazeObserver;
  /** (C1) 目的と接近の観察 (判断には影響しない) */
  readonly goals: GoalObserver;
  /** (C2a) 空間の推定の観察 (真の地形と比べる観察側。判断には影響しない) */
  readonly space: SpaceObserver;
  /** (C2b-1) 運動の単位の観察のまとめと、物理的な運動不能 (真の世界の側。判断には影響しない) */
  readonly episodes: EpisodeObserver;
  /** (AF) 周囲の認識・情報の獲得と、停止・休息の状況の観察 (観察者の真の世界と個体の信念を分けて記録。判断には影響しない) */
  readonly survey: SurveyObserver;
  energy: number;
  alive = true;
  readonly stats: AgentStats = { foodEaten: 0, firstFoodTime: null, deathTime: null };
  /** 嗅覚を使うか (v0.1 の初回範囲では既定で OFF) */
  smell = false;
  /** (AF) 研究用の生理条件: エネルギー消費の倍率 (1 = 現行。docs/DESIGN_AFFORDANCE.md §9.4) */
  energyCostScale = 1;
  /**
   * (AF) エネルギー消費の内訳 (観察用。シミュレーションの状態には影響しない)。
   * load* は倍率を掛ける前の活動負担 (起きている間の代謝・休息中の代謝・移動)、spent は実際に減ったエネルギー
   */
  readonly energyUse = { loadAwake: 0, loadRest: 0, loadMove: 0, spent: 0 };
  private seenTargets = new Map<string, Vec2>();
  private lastDecisionTime = -1;
  private episodeCount = 0;
  /** 行動ごとの累積時間 (秒)。観察・比較用で、シミュレーションの状態には影響しない */
  readonly timeByOption = Object.fromEntries(OPTION_IDS.map((id) => [id, 0])) as Record<OptionId, number>;

  constructor(
    readonly id: string,
    readonly profile: SpeciesProfile,
    pos: Vec2,
    heading: number,
    mode: MindMode,
    learner: QLearner,
    world: World,
    readonly mindModel: MindModel = 'v0.1',
    ablation?: Ablation,
  ) {
    this.body = new Body(profile.body, pos, heading);
    this.energy = profile.physiology.startEnergy;
    const opts = mindModel === 'v0.1' ? null : driveOptions(mindModel, ablation);
    const e01 = this.energy / profile.physiology.maxEnergy;
    this.brain = !opts
      ? new Brain(profile, mode, learner, world.cfg)
      : mindModel === 'af3'
        ? new AfBrain(profile, learner, world.cfg, e01) // (AF-3) 身体的に可能な行動の候補と評価
        : mindModel === 'afr'
          ? new AfrBrain(profile, learner, world.cfg, e01) // (afr) 内部状態のずれを減らす見込みで選ぶ研究仮説
          : mindModel === 'random'
            ? new RandomWalkBrain(profile, learner, world.cfg, e01)
            : opts.goalRetention
              ? new GoalBrain(profile, learner, world.cfg, e01, opts) // (C1) 目的を運動とは別に保持する
              : new DriveBrain(profile, learner, world.cfg, e01, opts);
    this.observer = new ActionObserver(this.brain);
    this.relations = new RelationObserver(this.brain, profile.senses, profile.body.radius);
    this.gaze = new GazeObserver(this.brain, profile);
    this.goals = new GoalObserver(this.brain);
    this.space = new SpaceObserver(this.brain, profile);
    this.episodes = new EpisodeObserver(this.brain);
    this.survey = new SurveyObserver(this.brain, profile.senses);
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
    // (B1) 視野は視線 (体の向き + 頭の向き) で判定する。頭が正面なら視線 = 体の向き
    const self = { pos: this.body.pos, heading: this.body.heading, gaze: this.body.gaze };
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
      // (B0) 奥行きと接触。乱数を使わないので、既存の知能の結果は変わらない
      depth: depthRays(self, senses, world),
      touch: {
        contact: this.body.contactAngle !== null,
        bearing: this.body.contactAngle === null ? null : wrapAngle(this.body.contactAngle - this.body.heading),
      },
      // (B1) 固有感覚 (頭の向き・体の速さ) と、空間の知識が求めたときだけ視線の先の地面の区画
      head: this.body.headAngle,
      speed: this.body.speed,
      // 地面の区画は 0.1 秒ごと (2 ステップに 1 回) に更新する (描画のない負荷を抑えるため。視線の切り替えは 0.4 秒以上の間隔)
      ground: this.brain instanceof DriveBrain && this.brain.wantsGround && Math.round(time / dt) % 2 === 0 ? groundView(self, senses, world) : undefined,
    };
    // (C2a) 空間の特徴の信念のための、細かい奥行き (毎ステップ) と足元の区画 (0.5m、0.1 秒ごと)
    if ((this.brain instanceof GoalBrain && this.brain.wantsSpace) || this.brain instanceof AfBrain) {
      percept.surfaces = surfaceScan(self, senses, world);
      // 足元は近く (6m 以内) だけを細かく、0.2 秒ごとに見る (遠くの地面は B1 の 1m の区画で見ている)
      if (Math.round(time / dt) % 4 === 1) percept.floor = groundView(self, senses, world, 0.5, FLOOR_RANGE);
    }

    const cmd = this.brain.decide(percept, {
      canSee: (p) => inView(self, senses, world, p),
      isFree: (p) => world.isFree(p, this.body.radius),
      rng,
    });
    this.emitObservations(percept, emit);
    const endEvent = (r: { action: OptionId; reason: EndReason; duration: number; moving: number; motive?: string }) => {
      this.relations.onActionEnd(world, r.reason, this.body.pos);
      emit({ type: 'action-end', agentId: this.id, ...r, duration: +r.duration.toFixed(2), moving: +r.moving.toFixed(2) });
    };
    this.observer.afterDecide(percept, false, endEvent);
    this.relations.onDecide(world, this.body.pos, this.body.heading, this.body.gaze);
    this.gaze.afterDecide(percept);
    this.goals.afterDecide(percept);
    const cur = this.brain.current?.id;
    if (cur) this.timeByOption[cur] += dt;
    this.body.command(cmd);
    // (AF-1) move の命令のときだけ、速さの制限反射のための感覚 (視覚の奥行き) を渡す。既存の命令では何もしない
    this.body.sense = cmd.kind === 'move' ? bodySense(self, senses, world, percept.surfaces) : null;
    this.body.step(dt, world);
    this.observer.afterMove(dt, this.body.lastStepDistance, this.body.stuck);
    this.gaze.afterMove(dt, this.body);
    this.episodes.afterMove(this.body, dt);

    const before = this.energy;
    const ateIds: string[] = [];
    // 摂食は反射 (運動系と同じく事前実装): 届く距離の餌は自動で食べる
    for (const f of world.food) {
      if (!f.active || dist(f.pos, this.body.pos) > this.body.radius + EAT_REACH) continue;
      const gained = world.consume(f);
      this.energy = Math.min(this.profile.physiology.maxEnergy, this.energy + gained);
      this.stats.foodEaten++;
      this.stats.firstFoodTime ??= time;
      this.brain.onAte(f.pos, `food:${f.id}`, time);
      this.observer.onAte(time);
      ateIds.push(`food:${f.id}`);
      this.goals.onAte(`food:${f.id}`);
      this.seenTargets.delete(`food:${f.id}`);
      emit({ type: 'ate', agentId: this.id, foodId: f.id, energy: gained, pos: { ...f.pos } });
    }
    this.relations.afterStep(world, time, dt, this.body.pos, this.body.contactAngle !== null, this.body.lastStepDistance, ateIds);

    const ph = this.profile.physiology;
    const resting = this.brain.current?.id === 'rest';
    const gaitMul = this.body.gait === 'run' ? 1.6 : 1;
    const metab = ph.metabolism * dt * (resting ? 0.5 : 1);
    const move = ph.moveCost * this.body.lastStepDistance * gaitMul;
    const load = metab + move;
    // 倍率 1 (P0) では従来と同じ式・同じ丸めになるよう、掛け算をしない (指紋を保つ)
    const cost = this.energyCostScale === 1 ? load : load * this.energyCostScale;
    const avail = this.energy;
    this.energy -= cost;
    if (resting) this.energyUse.loadRest += metab;
    else this.energyUse.loadAwake += metab;
    this.energyUse.loadMove += move;
    this.energyUse.spent += Math.min(cost, Math.max(0, avail));
    this.survey.afterStep(world, time, dt, self, Math.abs(this.body.speed), this.body.lastStepDistance);
    this.brain.addReward(((this.energy - before) / ph.maxEnergy) * REWARD_SCALE);

    if (this.energy <= 0) {
      this.energy = 0;
      this.alive = false;
      this.stats.deathTime = time;
      this.brain.finish({ ...percept, time: time + dt, energy01: 0 });
      this.observer.end(time + dt, 'exhausted', endEvent);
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
      const extra = d.reason !== undefined ? { motive: d.motive, reason: d.reason } : {};
      emit({ type: 'action', agentId: this.id, action: d.chosen, stateKey: d.stateKey, forced: d.forced, explored: d.explored, ...extra });
    }
    const mem = this.brain.memory;
    const fresh = mem.episodeTotal - this.episodeCount;
    for (const e of fresh > 0 ? mem.episodes.slice(-fresh) : []) {
      if (e.type !== 'ate') emit({ type: 'memory', agentId: this.id, kind: e.type, pos: { ...e.pos } });
    }
    this.episodeCount = mem.episodeTotal;
  }
}

/**
 * (AF-1) 身体の速さの制限反射に渡す感覚。知覚と同じ源 (視野の中の奥行きの光線、`surfaceScan`) で、乱数を使わない。
 * 知覚に既にあれば (C2a 以降) それを使う。身体は、これと自分の接触の感覚だけで減速を決める。
 */
export function bodySense(self: { pos: Vec2; heading: number; gaze?: number }, senses: SenseParams, world: World, scan?: SurfaceScan): BodySense {
  return { heading: self.heading, rays: (scan ?? surfaceScan(self, senses, world)).rays };
}

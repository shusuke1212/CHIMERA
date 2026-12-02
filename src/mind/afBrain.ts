import { wrapAngle } from '../core/math';
import type { Rng } from '../core/rng';
import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { SpeciesProfile } from '../species/profiles';
import type { BrainContext } from './brain';
import type { DriveInput } from './drives';
import { DriveBrain, V02_OPTIONS, type ActiveOption } from './driveBrain';
import type { QLearner } from './learner';
import type { OptionId } from './options';
import type { Percept } from './perception';
import type { AfrDetail } from './afrBrain';
import { SpaceBelief } from './spaceBelief';
import { assessCell, bodyCapabilities, type BodyCapabilities, type CellAssessment } from './traversal';

/**
 * (AF-3) アフォーダンス主体の行動生成の研究用モデル (docs/DESIGN_AFFORDANCE.md §3・§5〜§7・§9.6)。
 *
 * 知覚 → 身体的に可能な行動の候補 → 評価 (内部状態・情報の価値・活動の負担・危険・継続性) → 行動の継続・変更 → 身体命令 (move)
 *
 * - 座標の目的地を持たない。候補は「今の身体でできる運動」(向き × 速さ・下がる・その場で向きを変える・止まって見る・休む) だけで、
 *   状況による条件分岐で候補を出し入れしない (§5.1)。
 * - 判断の材料は個体自身の知覚と信念だけ (空間の知識 B1・空間の特徴の信念 C2a・身体能力の記述)。
 *   真の世界を問い合わせる機能 (`ctx.isFree`・`ctx.canSee`) は使わない。記録の格子の外は「分からない」として扱い、
 *   格子の範囲・端を評価に使わない (§5.4)。
 * - 未知は危険ではない。未知の方向は「確かに進めると分かっている距離」を伸ばさないだけで、見ることで確かめられる (§6.2)。
 * - 空腹は記録するが、評価には入れない (AF-4 まで)。
 * - 休息・停止は、他の候補と比べた結果として選ばれる。「一定の割合を見たら休む」などの条件は持たない。
 * - 数値はすべて仮置きで、全種共通。種の差は身体能力・感覚・生理の値からだけ生じる。
 */

/** 評価と継続性の数値 (仮置き。全種共通) */
export const AF = {
  /** 進む向きの候補の数 (全周を等分) */
  directions: 16,
  /** 進む速さの候補 (ゆっくり・歩く・走る)。ゆっくりは歩く速さの半分 */
  slowRatio: 0.5,
  /** 見込みの時間 (秒): この時間に確かに進めるか・どこから見られるかで候補を評価する */
  horizon: 1.5,
  /** 評価の間隔 (秒) */
  evaluateEvery: 0.2,
  /** 行動を変えてから、より良い候補への変更を検討するまでの最低時間 (秒) */
  minDuration: 1.0,
  /** 変更に必要な価値の差 (ヒステリシス) */
  switchMargin: 0.1,
  /** 変更するときのソフトマックスの温度 */
  temperature: 0.1,
  /** 進める距離を調べる刻みと最大距離 (m) */
  probeStep: 0.25,
  probeMax: 8,
  /** 見える範囲の推定: 光線の数と刻み (m) */
  viewRays: 24,
  viewStep: 0.75,
  /** 見える範囲の推定で、視線を遮ると扱う面の証拠の強さ */
  occluderEvidence: 0.3,
  /** 情報の価値の重み (× 好奇心)。既知の区画の再確認は未知の区画の発見より軽く数える */
  wInfo: 2.0,
  wReconfirm: 0.5,
  /** 活動の負担の重み: 負担 × (wEffort + wFatigueEffort × 疲労) */
  wEffort: 0.15,
  wFatigueEffort: 0.5,
  /** 休むことの価値 (× 疲労) */
  wRest: 1.0,
  /** 向きを変える負担 (π rad 回すときの値) */
  wTurn: 0.15,
  /** 面の近さ (危険・負荷) の重み */
  wRisk: 0.5,
  /** その場で向きを変える候補の角度 (rad) */
  turnStep: Math.PI / 2,
  /** 得た情報 (確かさの増加の合計、区画数相当) 1 あたりの好奇心の充足 */
  curiosityPerInfo: 0.002,
  /** 進めない証拠: 動こうとしているのに速さがこれ未満の状態が続いた時間 (秒) */
  stallSpeed: 0.1,
  stallTime: 0.6,
};

export type AfKind = 'move' | 'back' | 'turn' | 'stand' | 'rest';

export const AF_KIND_LABELS: Record<AfKind, string> = {
  move: '移動',
  back: '下がる',
  turn: 'その場で向きを変える',
  stand: '止まって見る',
  rest: '休む',
};

/** 時間の配分の比較用に、既存の行動の区分へ対応させる (意味は同じではない。AF の区分は別の列で記録する) */
const KIND_TO_OPTION: Record<AfKind, OptionId> = {
  move: 'explore',
  back: 'explore',
  turn: 'scan',
  stand: 'scan',
  rest: 'rest',
};

export type SpeedLevel = 'slow' | 'walk' | 'run';
export const SPEED_LABELS: Record<SpeedLevel, string> = {
  slow: 'ゆっくり',
  walk: '歩く',
  run: '走る',
};

/** 1 つの候補の評価。項はすべて表示・記録用 */
export interface AfCandidate {
  key: string;
  kind: AfKind;
  /** 進む・向く向き (世界座標)。止まる・休むは今の向き */
  direction: number;
  speedLevel: SpeedLevel | null;
  /** 命令の速さ (m/s。負は後退) */
  speed: number;
  /** 確かに空いていると分かっている距離 (m、個体の信念) と、通れない証拠までの距離 */
  knownFree: number;
  blockedAt: number;
  /** 見込みの時間に確かに進める距離 (m) と、望む距離に対する割合 (実現可能性) */
  reach: number;
  feasibility: number;
  /** その候補の後に見込まれる情報 (空間の知識の確かさの増加): 未知の区画の発見と、既知の区画の再確認 (視認距離の円の面積に対する割合) */
  infoNovel: number;
  infoKnown: number;
  /** 評価の項 */
  terms: {
    info: number;
    effort: number;
    rest: number;
    turn: number;
    risk: number;
    continuity: number;
  };
  value: number;
  prob: number;
  /** (afr) afr の評価の内訳。AF-3 では無い (terms は 0) */
  afr?: AfrDetail;
}

export type AfChangeReason = 'start' | 'better' | 'infeasible' | 'finished';

export const AF_CHANGE_LABELS: Record<AfChangeReason, string> = {
  start: '開始',
  better: '他の候補の価値が上回った',
  infeasible: '今の行動が身体的に成り立たなくなった',
  finished: '向きを変え終えた',
};

export interface AfDecision {
  time: number;
  reason: AfChangeReason;
  /** 変更前の行動 */
  from: string | null;
  chosen: AfCandidate;
  /** 変更の時点の候補 (価値の高い順) */
  candidates: AfCandidate[];
  /** 成り立たなくなった理由 (infeasible のとき) */
  detail?: string;
}

export interface AfAction extends ActiveOption {
  kind: AfKind;
  key: string;
  direction: number;
  speedLevel: SpeedLevel | null;
  speed: number;
  /** その場で向きを変える目標の向き (turn のみ) */
  turnTo: number | null;
}

export interface AfSummary {
  /** 行動の種類ごとの時間 (秒) */
  time: Record<AfKind, number>;
  /** 行動の変更の回数 (理由別) */
  changes: Record<AfChangeReason, number>;
  /** 同じ行動の中での向きの調整 (隣の向きへ) の回数 */
  adjustments: number;
  /** 個体の空間の知識で、確かさが上がった量の合計 (未知の区画を初めて見た分・既知の区画を見直した分。区画数相当) */
  infoGainNovel: number;
  infoGainKnown: number;
  /** 休息を選んだ時点の、止まって見る候補の情報の価値 (未知・既知) の平均 (個体の推定) */
  restInfoNovel: number | null;
  restInfoKnown: number | null;
  /** 評価の回数 */
  evaluations: number;
}

const KINDS: AfKind[] = ['move', 'back', 'turn', 'stand', 'rest'];

export class AfBrain extends DriveBrain {
  /** (C2a) 空間の特徴の信念 */
  readonly space: SpaceBelief;
  protected readonly caps: Record<'walk' | 'run', BodyCapabilities>;
  protected nextEval = 0;
  /** 直近の評価 (表示用。変更しなかった評価も含む) */
  lastCandidates: AfCandidate[] = [];
  lastAf: AfDecision | null = null;
  /** 直近の行動の変更の理由 (行動の観察が使う) */
  lastChange: AfChangeReason = 'start';
  protected stallFor = 0;
  private infoPending = 0;
  protected readonly stats = {
    time: Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<AfKind, number>,
    changes: { start: 0, better: 0, infeasible: 0, finished: 0 } as Record<AfChangeReason, number>,
    adjustments: 0,
    infoGainNovel: 0,
    infoGainKnown: 0,
    restNovel: 0,
    restKnown: 0,
    restN: 0,
    evaluations: 0,
  };

  constructor(profile: SpeciesProfile, learner: QLearner, world: { width: number; depth: number }, energy01: number) {
    // 空間の知識と頭の注意は B1 と同じものを使う (目的の保持・探索先の選び方は使わない)
    super(profile, learner, world, energy01, {
      ...V02_OPTIONS,
      fixExploreArrival: true,
      spatialKnowledge: true,
      headAttention: true,
    });
    this.space = this.createSpace(world, profile.body.radius);
    this.caps = {
      walk: bodyCapabilities(profile, 'walk'),
      run: bodyCapabilities(profile, 'run'),
    };
  }

  /** 空間の特徴の信念を作る (afr は保持の見込みを変えた信念を使う。AF-3 は C2a と同じ) */
  protected createSpace(world: { width: number; depth: number }, radius: number): SpaceBelief {
    return new SpaceBelief(world.width, world.depth, radius);
  }

  /** (C2a と同じ) 知覚に細かい奥行きと足元の区画を入れてほしい */
  get wantsSpace(): boolean {
    return true;
  }

  /** 今の行動 (AF の記述つき) */
  get afAction(): AfAction | null {
    return this.current as AfAction | null;
  }

  /** 今の行動の種類 (観察用) */
  get kind(): AfKind | null {
    return this.afAction?.kind ?? null;
  }

  summary(): AfSummary {
    const s = this.stats;
    return {
      time: { ...s.time },
      changes: { ...s.changes },
      adjustments: s.adjustments,
      infoGainNovel: s.infoGainNovel,
      infoGainKnown: s.infoGainKnown,
      restInfoNovel: s.restN ? s.restNovel / s.restN : null,
      restInfoKnown: s.restN ? s.restKnown / s.restN : null,
      evaluations: s.evaluations,
    };
  }

  /** 好奇心は、見回した時間や訪れた区画ではなく、実際に得た情報 (確かさの増加) で満たされる (§6.5) */
  protected override driveInputOverride(): Partial<DriveInput> {
    const x = this.infoPending * AF.curiosityPerInfo;
    this.infoPending = 0;
    return { novelPlace: 0, scanning: false, informationSatisfied: x };
  }

  /** 空腹は AF-4 まで評価に入れない (注意の食べ物の項にも渡さない) */
  override attentionInput(p: Percept) {
    return { ...super.attentionInput(p), hunger: 0, foodCues: [] as { pos: Vec2; weight: number }[] };
  }

  override decide(p: Percept, ctx: BrainContext): MotorCommand {
    this.lastPercept = p;
    this.updateDrives(p);
    // 作業記憶: 「見えるはずの場所に無い」の判定に真の遮蔽を使わない (KI-14)。確かめられないものは消さない
    this.memory.observe(p, () => false);
    this.space.observe(p);

    const cur = this.afAction;
    if (cur) this.stats.time[cur.kind] += p.dt;
    // 進めない証拠 (固有感覚): 進もうとしているのに速さが出ない
    if (cur && (cur.kind === 'move' || cur.kind === 'back') && Math.abs(cur.speed) >= 0.3 && Math.abs(p.speed ?? 0) < AF.stallSpeed && p.time - cur.start > AF.stallTime) {
      this.stallFor += p.dt;
    } else this.stallFor = 0;

    if (!cur) {
      this.choose(p, ctx.rng, 'start', null);
    } else {
      const fail = this.infeasible(cur, p);
      if (fail) this.choose(p, ctx.rng, fail === 'finished' ? 'finished' : 'infeasible', cur, fail === 'finished' ? undefined : fail);
      else if (p.time + 1e-9 >= this.nextEval) this.reevaluate(p, ctx.rng, cur);
    }
    return this.motor(this.afAction!, p);
  }

  // ---------- 候補と評価 ----------

  /** 今の行動が身体的に成り立たなくなったか (成り立たなければ、継続性に関係なくすぐ選び直す。§7.3) */
  protected infeasible(cur: AfAction, p: Percept): string | null {
    if (cur.kind === 'turn') return cur.turnTo !== null && Math.abs(wrapAngle(cur.turnTo - p.heading)) < 0.05 ? 'finished' : null;
    if (cur.kind !== 'move' && cur.kind !== 'back') return null;
    const motion = cur.kind === 'back' ? wrapAngle(p.heading + Math.PI) : cur.direction;
    if (p.touch?.contact && p.touch.bearing !== null) {
      const contact = wrapAngle(p.heading + p.touch.bearing);
      if (Math.abs(wrapAngle(contact - motion)) < Math.PI / 3) return '進む向きに触れた';
    }
    if (this.stallFor >= AF.stallTime) return '進もうとしても進めない';
    const probe = this.probe(motion, p.pos, p.time, cur.speedLevel === 'run' ? 'run' : 'walk');
    const stop = stopDistance(Math.abs(cur.speed), this.profile.body.accel);
    if (probe.blockedAt < stop + 0.1) return '進む向きのすぐ先に通れない証拠';
    return null;
  }

  /** 進む向きに沿って、信念から「確かに空いている距離」と「通れない証拠までの距離」・面の近さを調べる */
  protected probe(angle: number, from: Vec2, time: number, mode: 'walk' | 'run', cache?: Map<number, CellAssessment>): { knownFree: number; blockedAt: number; near: number[] } {
    const cap = this.caps[mode];
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    let knownFree = -1;
    let blockedAt = Infinity;
    const near: number[] = [];
    const own = this.space.cellOf(from);
    for (let d = AF.probeStep; d <= AF.probeMax + 1e-9; d += AF.probeStep) {
      const i = this.space.cellOf({ x: from.x + dx * d, z: from.z + dz * d });
      // 記録の格子の外は「分からない」(格子の端を外周として扱わない)
      if (i < 0) {
        if (knownFree < 0) knownFree = d - AF.probeStep;
        near.push(0);
        continue;
      }
      if (i === own) {
        near.push(0);
        continue;
      }
      let a = cache?.get(i);
      if (!a) {
        a = assessCell(this.space, i, time, cap);
        cache?.set(i, a);
      }
      near.push(a.near);
      if (a.passability === 'blocked') {
        if (knownFree < 0) knownFree = d - AF.probeStep;
        blockedAt = d - AF.probeStep;
        break;
      }
      if (a.passability === 'unknown' && knownFree < 0) knownFree = d - AF.probeStep;
    }
    if (knownFree < 0) knownFree = AF.probeMax;
    return { knownFree, blockedAt, near };
  }

  /**
   * 位置 pos から見たときに見込まれる情報の量 (空間の知識の確かさの増加。視認距離の円の面積に対する割合)。
   * 一度も見ていない区画 (未知の発見) と、見たことがあるが確かさが薄れた区画 (既知の再確認) を分けて返す。
   * 遠くから見た区画は確かさが上がりきらない (空間の知識の式) ので、見込みも距離で小さくなる。
   * 視線を遮るかどうかは個体の信念 (目の高さ以上の面の証拠) だけで決め、真の遮蔽は使わない。
   * 頭の届く範囲 (頭の範囲 + 視野の半分) の扇だけを数える。from があれば、今の位置・向きの扇の外だけを数える (その場で向きを変える候補)。
   */
  private viewInfo(pos: Vec2, facing: number, time: number, outsideOf?: number): { novel: number; known: number } {
    const s = this.profile.senses;
    const R = s.visionRange;
    const half = Math.min(Math.PI, this.profile.body.headRange + (s.fovDeg * Math.PI) / 360);
    const k = this.knowledge!;
    const o = k.cellCenter(0);
    const cs = k.cellSize;
    const n = AF.viewRays;
    const step = AF.viewStep;
    const dTheta = (2 * half) / n;
    let novel = 0;
    let known = 0;
    for (let r = 0; r < n; r++) {
      const ang = facing - half + (r + 0.5) * dTheta;
      if (outsideOf !== undefined && Math.abs(wrapAngle(ang - outsideOf)) <= half) continue;
      const ux = Math.cos(ang);
      const uz = Math.sin(ang);
      for (let d = step * 0.5; d <= R; d += step) {
        const q = { x: pos.x + ux * d, z: pos.z + uz * d };
        const w = d * dTheta * step;
        // その距離から見たときに得られる確かさ (空間の知識の式と同じ: 近いほど確か)。見込みの情報 = 確かさの増加
        const attain = 1 - (0.5 * d) / R;
        const c = Math.floor((q.x - o.x) / cs + 0.5);
        const rr = Math.floor((q.z - o.z) / cs + 0.5);
        if (c < 0 || rr < 0 || c >= k.cols || rr >= k.rows) {
          novel += w * attain; // 記録の外も「分からない」
        } else {
          const i = rr * k.cols + c;
          const gain = attain - k.currentCertainty(i, time);
          if (gain > 0) {
            if (k.count[i] === 0) novel += w * gain;
            else known += w * gain;
          }
        }
        const si = this.space.cellOf(q);
        if (si >= 0 && this.space.evidence('surface', si, time) >= AF.occluderEvidence && this.space.surfaceHeight[si] >= s.eyeHeight) break;
      }
    }
    const area = Math.PI * R * R;
    return { novel: novel / area, known: known / area };
  }

  /** すべての候補を評価する (候補は身体的な可能性だけで作り、状況で出し入れしない) */
  private evaluateAf(p: Percept, cur: AfAction | null): AfCandidate[] {
    const b = this.profile.body;
    const ph = this.profile.physiology;
    const d = this.drives;
    const T = AF.horizon;
    const cache = new Map<number, CellAssessment>();
    const infoCache = new Map<string, { novel: number; known: number }>();
    const info = (pos: Vec2, facing: number, outsideOf?: number) => {
      const key = `${Math.round(pos.x * 4)},${Math.round(pos.z * 4)},${outsideOf === undefined ? 'a' : Math.round(facing * 8)}`;
      let v = infoCache.get(key);
      if (!v) infoCache.set(key, (v = this.viewInfo(pos, facing, p.time, outsideOf)));
      return v;
    };
    // 活動の負担: 止まっているときに比べて増えるエネルギーの消費の速さ ÷ 代謝 (自分の生理の記述から。P0・P1 で同じ)
    const effortOf = (speed: number, run: boolean) => (ph.moveCost * Math.abs(speed) * (run ? 1.6 : 1)) / ph.metabolism;
    const turnOf = (dir: number) => (AF.wTurn * Math.abs(wrapAngle(dir - p.heading))) / Math.PI;
    const effortWeight = AF.wEffort + AF.wFatigueEffort * d.fatigue;
    const out: AfCandidate[] = [];
    const push = (
      c: Omit<AfCandidate, 'value' | 'prob' | 'terms'> & {
        effort: number;
        turn: number;
        risk: number;
        rest: number;
      },
    ) => {
      const infoTerm = d.curiosity * AF.wInfo * (c.infoNovel + AF.wReconfirm * c.infoKnown);
      const terms = {
        info: infoTerm,
        effort: -effortWeight * c.effort,
        rest: c.rest,
        turn: -c.turn,
        risk: -AF.wRisk * c.risk,
        continuity: 0,
      };
      if (cur && cur.key === c.key) terms.continuity = 0; // 継続性は変更の判断 (ヒステリシス) で扱う
      const value = terms.info + terms.effort + terms.rest + terms.turn + terms.risk + terms.continuity;
      const { effort: _e, turn: _t, risk: _r, rest: _s, ...rest } = c;
      out.push({ ...rest, terms, value, prob: 0 });
    };

    const here = info(p.pos, p.heading);
    // 止まって見る: 今の位置から頭で届く範囲
    push({
      key: 'stand',
      kind: 'stand',
      direction: p.heading,
      speedLevel: null,
      speed: 0,
      knownFree: 0,
      blockedAt: Infinity,
      reach: 0,
      feasibility: 1,
      infoNovel: here.novel,
      infoKnown: here.known,
      effort: 0,
      turn: 0,
      risk: 0,
      rest: 0,
    });
    // 休む: 情報は得る理由にならない (注意と知覚は休息中も働く)。代謝が半分になる分だけ負担が軽い
    push({
      key: 'rest',
      kind: 'rest',
      direction: p.heading,
      speedLevel: null,
      speed: 0,
      knownFree: 0,
      blockedAt: Infinity,
      reach: 0,
      feasibility: 1,
      infoNovel: 0,
      infoKnown: 0,
      effort: -0.5,
      turn: 0,
      risk: 0,
      rest: AF.wRest * d.fatigue,
    });
    // その場で向きを変える: 頭の届く範囲の外に新しく入る分だけが情報になる
    for (const side of [1, -1]) {
      const to = wrapAngle(p.heading + side * AF.turnStep);
      const v = info(p.pos, to, p.heading);
      push({
        key: side > 0 ? 'turn+' : 'turn-',
        kind: 'turn',
        direction: to,
        speedLevel: null,
        speed: 0,
        knownFree: 0,
        blockedAt: Infinity,
        reach: 0,
        feasibility: 1,
        infoNovel: v.novel,
        infoKnown: v.known,
        effort: 0,
        turn: turnOf(to),
        risk: 0,
        rest: 0,
      });
    }
    // 進む (向き × 速さ) と下がる
    const speeds: [SpeedLevel, number][] = [
      ['slow', b.walkSpeed * AF.slowRatio],
      ['walk', b.walkSpeed],
      ['run', b.runSpeed],
    ];
    const moves: {
      level: SpeedLevel | null;
      speed: number;
      dir: number;
      motion: number;
      kind: AfKind;
      key: string;
    }[] = [];
    for (let k = 0; k < AF.directions; k++) {
      const dir = wrapAngle((2 * Math.PI * k) / AF.directions);
      for (const [level, speed] of speeds)
        moves.push({
          level,
          speed,
          dir,
          motion: dir,
          kind: 'move',
          key: `m${k}${level[0]}`,
        });
    }
    moves.push({
      level: null,
      speed: -b.backSpeed,
      dir: p.heading,
      motion: wrapAngle(p.heading + Math.PI),
      kind: 'back',
      key: 'back',
    });
    const probes = new Map<string, ReturnType<AfBrain['probe']>>();
    for (const m of moves) {
      const mode = m.level === 'run' ? 'run' : 'walk';
      const pk = `${m.motion.toFixed(4)}${mode}`;
      let pr = probes.get(pk);
      if (!pr) probes.set(pk, (pr = this.probe(m.motion, p.pos, p.time, mode, cache)));
      const v = Math.abs(m.speed);
      const want = v * T;
      const reach = Math.max(0, Math.min(want, pr.knownFree - stopDistance(v, b.accel)));
      const end = {
        x: p.pos.x + Math.cos(m.motion) * reach,
        z: p.pos.z + Math.sin(m.motion) * reach,
      };
      const facing = m.kind === 'back' ? p.heading : m.dir;
      const vi = info(end, facing);
      const steps = Math.max(1, Math.ceil(reach / AF.probeStep));
      let risk = 0;
      for (let j = 0; j < Math.min(steps, pr.near.length); j++) risk = Math.max(risk, pr.near[j]);
      risk *= m.level === 'run' ? this.caps.run.riskScale : this.caps.walk.riskScale;
      push({
        key: m.key,
        kind: m.kind,
        direction: m.dir,
        speedLevel: m.level,
        speed: m.speed,
        knownFree: pr.knownFree,
        blockedAt: pr.blockedAt,
        reach,
        feasibility: want > 0 ? reach / want : 0,
        infoNovel: vi.novel,
        infoKnown: vi.known,
        effort: effortOf(v, m.level === 'run'),
        turn: m.kind === 'back' ? 0 : turnOf(m.dir),
        risk,
        rest: 0,
      });
    }
    this.stats.evaluations++;
    return out;
  }

  /** 定期の評価: 隣の向きへの調整 (行動の変更ではない) と、より良い候補への変更 (ヒステリシス) */
  private reevaluate(p: Percept, rng: Rng, cur: AfAction): void {
    this.nextEval = p.time + AF.evaluateEvery;
    const cands = this.evaluateAf(p, cur);
    this.lastCandidates = sortByValue(cands);
    let me = cands.find((c) => c.key === cur.key);
    if (!me) return;
    // 同じ速さの隣の向き (±1) が今の向きより良ければ、向きを調整する (身体の旋回で緩く曲がる)
    if (cur.kind === 'move') {
      const k = Number(cur.key.slice(1, -1));
      const n = AF.directions;
      const lv = cur.key.slice(-1);
      for (const kk of [(k + 1) % n, (k + n - 1) % n]) {
        const nb = cands.find((c) => c.key === `m${kk}${lv}`);
        if (nb && nb.value > me.value) me = nb;
      }
      if (me.key !== cur.key) {
        cur.key = me.key;
        cur.direction = me.direction;
        this.stats.adjustments++;
      }
    }
    if (p.time - cur.start < AF.minDuration) return;
    const best = cands.reduce((a, c) => (c.value > a.value ? c : a));
    if (best.key !== me.key && best.value > me.value + AF.switchMargin) this.selectAf(p, rng, 'better', cur, cands);
  }

  private choose(p: Percept, rng: Rng, reason: AfChangeReason, cur: AfAction | null, detail?: string): void {
    this.nextEval = p.time + AF.evaluateEvery;
    const cands = this.evaluateAf(p, cur);
    this.selectAf(p, rng, reason, cur, cands, detail);
  }

  /** 行動を変える: 今の行動以外の候補からソフトマックスで選ぶ (確率的な選択は変えるときだけ。§7.2) */
  private selectAf(p: Percept, rng: Rng, reason: AfChangeReason, cur: AfAction | null, cands: AfCandidate[], detail?: string): void {
    const pool = cands.filter((c) => !cur || c.key !== cur.key);
    const max = Math.max(...pool.map((c) => c.value));
    let sum = 0;
    for (const c of pool) sum += c.prob = Math.exp((c.value - max) / AF.temperature);
    for (const c of pool) c.prob /= sum;
    let r = rng.next();
    let chosen = pool[pool.length - 1];
    for (const c of pool) {
      r -= c.prob;
      if (r <= 0) {
        chosen = c;
        break;
      }
    }
    this.stats.changes[reason]++;
    if (chosen.kind === 'rest') {
      this.stats.restNovel += cands.find((c) => c.key === 'stand')?.infoNovel ?? 0;
      this.stats.restKnown += cands.find((c) => c.key === 'stand')?.infoKnown ?? 0;
      this.stats.restN++;
    }
    this.lastChange = reason;
    this.lastCandidates = sortByValue(cands);
    this.lastAf = {
      time: p.time,
      reason,
      from: cur ? describe(cur) : null,
      chosen,
      candidates: this.lastCandidates,
      detail,
    };
    this.optionCounts[KIND_TO_OPTION[chosen.kind]]++;
    const next: AfAction = {
      id: KIND_TO_OPTION[chosen.kind],
      start: p.time,
      target: null,
      targetId: null,
      scanDir: 1,
      motive: chosen.kind === 'rest' ? 'fatigue' : chosen.terms.info > 0.05 ? 'curiosity' : 'base',
      kind: chosen.kind,
      key: chosen.key,
      direction: chosen.direction,
      speedLevel: chosen.speedLevel,
      speed: chosen.speed,
      turnTo: chosen.kind === 'turn' ? chosen.direction : null,
    };
    this.current = next;
    this.stallFor = 0;
  }

  /** 身体命令 (AF-1 の move。止まる・休むは idle)。見る方向は B1 の注意が決める */
  protected motor(a: AfAction, p: Percept): MotorCommand {
    let motor: MotorCommand;
    switch (a.kind) {
      case 'move':
        motor = {
          kind: 'move',
          direction: a.direction,
          speed: a.speed,
          gait: a.speedLevel === 'run' ? 'run' : 'walk',
        };
        break;
      case 'back':
        motor = {
          kind: 'move',
          direction: p.heading,
          speed: a.speed,
          gait: 'walk',
        };
        break;
      case 'turn':
        motor = {
          kind: 'move',
          direction: a.turnTo ?? p.heading,
          speed: 0,
          gait: 'walk',
        };
        break;
      default:
        motor = { kind: 'idle' };
    }
    this.lastGait = motor.kind === 'move' ? motor.gait : null;
    // 空間の知識を更新し、得た情報 (確かさの増加) を測る。次のステップの好奇心の充足に使う
    const k = this.knowledge!;
    const g = p.ground;
    let before: number[] | null = null;
    let wasNew: boolean[] | null = null;
    if (g) {
      before = g.cells.map((i) => k.currentCertainty(i, p.time));
      wasNew = g.cells.map((i) => k.count[i] === 0 && k.lastSeen[i] === -Infinity);
    }
    k.observe(p, (id) => this.memory.working.has(id));
    if (g && before && wasNew) {
      for (let j = 0; j < g.cells.length; j++) {
        const gain = k.currentCertainty(g.cells[j], p.time) - before[j];
        if (gain <= 0) continue;
        if (wasNew[j]) this.stats.infoGainNovel += gain;
        else this.stats.infoGainKnown += gain;
        this.infoPending += gain;
      }
    }
    return { ...motor, look: this.attention!.update(this.attentionInput(p)) };
  }
}

export function stopDistance(v: number, accel: number): number {
  return (v * v) / (2 * accel);
}

function sortByValue(c: AfCandidate[]): AfCandidate[] {
  return [...c].sort((a, b) => b.value - a.value);
}

export function describe(a: { kind: AfKind; speedLevel: SpeedLevel | null; direction: number }): string {
  if (a.kind === 'move') return `${AF_KIND_LABELS.move} (${SPEED_LABELS[a.speedLevel ?? 'walk']}・${Math.round((a.direction * 180) / Math.PI)}°)`;
  if (a.kind === 'turn') return `${AF_KIND_LABELS.turn} (${Math.round((a.direction * 180) / Math.PI)}° へ)`;
  return AF_KIND_LABELS[a.kind];
}

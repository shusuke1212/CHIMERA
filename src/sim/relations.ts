import { dist } from '../core/math';
import type { Vec2 } from '../core/types';
import { inView } from '../mind/perception';
import type { Mind } from '../mind/mind';
import type { OptionId } from '../mind/options';
import type { SenseParams } from '../species/profiles';
import type { World } from '../world/world';
import type { EndReason } from './observer';

/**
 * (B0) 個体と環境の物理的な関係の観察。真の世界の情報を使う観察側の記録で、知能には渡さない。
 * 判断・乱数・身体には影響しない。
 *
 * 接近の失敗の分類は「観察上の推定」であり、個体の内部で何が起きたかを断定するものではない (docs/DESIGN_BODY.md)。
 */

/** ターゲットへの接近 1 回の結果 */
export type ApproachOutcome =
  | 'direct' // まっすぐ到達
  | 'detour' // 遠回りして到達
  | 'body' // 推定: 身体制御 (まっすぐ通れるのに行き詰まった・時間切れ)
  | 'perception' // 推定: 知覚 (通り道の手がかりが、開始時に見えていなかった)
  | 'goal' // 推定: 目標選択 (通り道の手がかりは見えていたが、直進を続けた)
  | 'unreachable' // 通り道が無い
  | 'abandoned'; // 途中で別の行動に移った (失敗とは数えない)

export const APPROACH_OUTCOMES: ApproachOutcome[] = ['direct', 'detour', 'body', 'perception', 'goal', 'unreachable', 'abandoned'];

export const APPROACH_LABELS: Record<ApproachOutcome, string> = {
  direct: 'まっすぐ到達',
  detour: '遠回りして到達',
  body: '推定: 身体制御',
  perception: '推定: 知覚',
  goal: '推定: 目標選択',
  unreachable: '通り道なし',
  abandoned: '中断',
};

export interface RelationSummary {
  /** 障害物・外壁に触れた回数 */
  contacts: number;
  /** ターゲットが見えているのに、まっすぐには行けなかった時間 (秒) */
  visibleBlocked: number;
  /** 最初に見えてから到達するまでの時間の平均 (秒)。到達がなければ null */
  sightToReach: number | null;
  /** 位置推定の誤差の平均 (m): 近い (4m 未満)・中 (4〜8m)・遠い (8m 以上)。観測がなければ null */
  estimateError: { near: number | null; mid: number | null; far: number | null };
  approaches: Record<ApproachOutcome, number>;
  /** 到達した接近の、実際の移動距離 ÷ (開始位置から到達位置までの直線距離) の平均 */
  detourRatio: number | null;
}

const APPROACH_ACTIONS: OptionId[] = ['eat_visible', 'recall_food', 'forage_site'];
const CELL = 0.5;

/** 体の幅を考えて、a から b へまっすぐ通れるか (中心線と左右の端の 3 本) */
export function straightPassable(world: World, a: Vec2, b: Vec2, radius: number): boolean {
  const d = dist(a, b);
  if (d < 1e-6) return true;
  const nx = (-(b.z - a.z) / d) * radius;
  const nz = ((b.x - a.x) / d) * radius;
  return (
    world.lineOfSight(a, b) &&
    world.lineOfSight({ x: a.x + nx, z: a.z + nz }, { x: b.x + nx, z: b.z + nz }) &&
    world.lineOfSight({ x: a.x - nx, z: a.z - nz }, { x: b.x - nx, z: b.z - nz })
  );
}

/** 通行できる格子 (体の半径ごと・世界ごとにキャッシュ) */
const gridCache = new WeakMap<World, Map<number, { cols: number; rows: number; free: Uint8Array }>>();
function grid(world: World, radius: number) {
  let byR = gridCache.get(world);
  if (!byR) gridCache.set(world, (byR = new Map()));
  let g = byR.get(radius);
  if (!g) {
    const cols = Math.ceil(world.cfg.width / CELL);
    const rows = Math.ceil(world.cfg.depth / CELL);
    const free = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) free[r * cols + c] = world.isFree(cellCenter(world, c, r), radius) ? 1 : 0;
    byR.set(radius, (g = { cols, rows, free }));
  }
  return g;
}
const cellCenter = (world: World, c: number, r: number): Vec2 => ({ x: -world.halfW + (c + 0.5) * CELL, z: -world.halfD + (r + 0.5) * CELL });
const cellOf = (world: World, p: Vec2, cols: number, rows: number) => {
  const c = Math.min(cols - 1, Math.max(0, Math.floor((p.x + world.halfW) / CELL)));
  const r = Math.min(rows - 1, Math.max(0, Math.floor((p.z + world.halfD) / CELL)));
  return r * cols + c;
};

/** 格子上の最短経路 (幅優先探索)。通り道が無ければ null */
export function gridPath(world: World, a: Vec2, b: Vec2, radius: number): Vec2[] | null {
  const { cols, rows, free } = grid(world, radius);
  const start = cellOf(world, a, cols, rows);
  const goal = cellOf(world, b, cols, rows);
  const prev = new Int32Array(cols * rows).fill(-1);
  prev[start] = start;
  const queue = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    if (cur === goal) break;
    const c = cur % cols;
    const r = (cur - c) / cols;
    for (let dr = -1; dr <= 1; dr++)
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const nc = c + dc;
        const nr = r + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const n = nr * cols + nc;
        if (prev[n] !== -1 || !free[n]) continue;
        if (dr && dc && (!free[r * cols + nc] || !free[nr * cols + c])) continue; // 角をすり抜けない
        prev[n] = cur;
        queue.push(n);
      }
  }
  if (prev[goal] === -1) return null;
  const path: Vec2[] = [];
  for (let n = goal; n !== start; n = prev[n]) path.push(cellCenter(world, n % cols, Math.floor(n / cols)));
  path.reverse();
  return path;
}

interface Episode {
  ref: unknown;
  start: Vec2;
  heading: number;
  /** (B1) 開始時の視線の向き */
  gaze: number;
  goal: Vec2 | null;
  travelled: number;
}

export class RelationObserver {
  private contacts = 0;
  private wasTouching = false;
  private visibleBlocked = 0;
  private firstSeen = new Map<string, number>();
  private reachTimes: number[] = [];
  private errSum = { near: 0, mid: 0, far: 0 };
  private errN = { near: 0, mid: 0, far: 0 };
  private readonly approaches = Object.fromEntries(APPROACH_OUTCOMES.map((o) => [o, 0])) as Record<ApproachOutcome, number>;
  private ratios: number[] = [];
  private ep: Episode | null = null;

  constructor(
    private readonly brain: Mind,
    private readonly senses: SenseParams,
    private readonly radius: number,
  ) {}

  /** 行動が始まった直後に呼ぶ */
  onDecide(world: World, pos: Vec2, heading: number, gaze = heading): void {
    const cur = this.brain.current;
    if (cur && APPROACH_ACTIONS.includes(cur.id) && (!this.ep || this.ep.ref !== cur)) {
      this.ep = { ref: cur, start: { ...pos }, heading, gaze, goal: cur.target ? { ...cur.target } : null, travelled: 0 };
    }
    if (cur && this.ep && !this.ep.goal && cur === this.ep.ref && cur.target) this.ep.goal = { ...cur.target };
    void world;
  }

  /** 行動が終わったとき (ActionObserver の終了理由と、その時点の位置を受け取る) */
  onActionEnd(world: World, reason: EndReason, pos: Vec2): void {
    const ep = this.ep;
    if (!ep) return;
    this.ep = null;
    if (!ep.goal) return;
    const straight = straightPassable(world, ep.start, ep.goal, this.radius);
    let outcome: ApproachOutcome;
    if (reason === 'ate' || reason === 'arrived') {
      outcome = straight ? 'direct' : 'detour';
      // 遠回りの度合い = 実際の移動距離 ÷ 開始位置から到達した位置までの直線距離
      const d = dist(ep.start, pos);
      if (d > 0.5) this.ratios.push(ep.travelled / d);
    } else if (reason === 'stuck' || reason === 'timeout') {
      if (straight) outcome = 'body';
      else {
        const path = gridPath(world, ep.start, ep.goal, this.radius);
        if (!path) outcome = 'unreachable';
        else {
          // 開始位置からまっすぐ行ける、経路上で最も先の点 = 最初に目指すべき中継点
          let waypoint = path[0];
          for (const p of path) if (straightPassable(world, ep.start, p, this.radius)) waypoint = p;
          const seen = inView({ pos: ep.start, heading: ep.heading, gaze: ep.gaze }, this.senses, world, waypoint);
          outcome = seen ? 'goal' : 'perception';
        }
      }
    } else outcome = 'abandoned';
    this.approaches[outcome]++;
  }

  /** 毎ステップ、身体が動いて摂食を処理した後に呼ぶ */
  afterStep(world: World, time: number, dt: number, pos: Vec2, touching: boolean, stepDistance: number, ateIds: string[]): void {
    if (touching && !this.wasTouching) this.contacts++;
    this.wasTouching = touching;
    if (this.ep) this.ep.travelled += stepDistance;

    const p = this.brain.lastPercept;
    if (p) {
      let blocked = false;
      for (const o of p.visible) {
        if (o.kind !== 'food') continue;
        const truth = world.food.find((f) => `food:${f.id}` === o.id);
        if (!truth) continue;
        if (!this.firstSeen.has(o.id)) this.firstSeen.set(o.id, time);
        const err = dist(o.pos, truth.pos);
        const bin = o.distance < 4 ? 'near' : o.distance < 8 ? 'mid' : 'far';
        this.errSum[bin] += err;
        this.errN[bin]++;
        if (!blocked && !straightPassable(world, pos, truth.pos, this.radius)) blocked = true;
      }
      if (blocked) this.visibleBlocked += dt;
    }
    for (const id of ateIds) {
      const t0 = this.firstSeen.get(id);
      if (t0 !== undefined) this.reachTimes.push(time - t0);
      this.firstSeen.delete(id);
    }
  }

  summary(): RelationSummary {
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const e = (k: 'near' | 'mid' | 'far') => (this.errN[k] ? this.errSum[k] / this.errN[k] : null);
    return {
      contacts: this.contacts,
      visibleBlocked: this.visibleBlocked,
      sightToReach: mean(this.reachTimes),
      estimateError: { near: e('near'), mid: e('mid'), far: e('far') },
      approaches: { ...this.approaches },
      detourRatio: mean(this.ratios),
    };
  }
}

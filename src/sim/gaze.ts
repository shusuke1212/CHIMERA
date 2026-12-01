import type { Body } from '../body/body';
import { DriveBrain } from '../mind/driveBrain';
import type { Mind } from '../mind/mind';
import type { Percept } from '../mind/perception';
import type { SpeciesProfile } from '../species/profiles';

/**
 * (B1) 頭部と視線の観察。知能の外側から記録するだけで、判断・乱数・身体には影響しない。
 * B1 の知能 (頭を正面に固定した比較条件も含む) のときだけ記録する。
 */
export interface GazeSummary {
  /** 視線の切り替え回数 (毎分) */
  switchesPerMin: number;
  /** 注視の長さ (秒) の中央値。切り替えが無ければ null */
  fixationMedian: number | null;
  /** 注視の長さの分布 (回数): 0.5 秒未満 / 0.5〜1 / 1〜2 / 2〜4 / 4 秒以上 */
  fixationBins: [number, number, number, number, number];
  /** 頭が正面から 15° 以上ずれていた時間の割合 */
  headTurnedShare: number;
  /** 頭の向きの絶対値の平均 (度) */
  meanHeadDeg: number;
  /** 体ごと見回した回数 (行動「見回す」の開始回数、毎分) */
  bodyScansPerMin: number;
  /** 一度でも見えた地面の区画の数 */
  cellsSeen: number;
  /** 移動 1m あたりに新しく見えた区画の数 (m²/m、区画は 1m 四方) */
  cellsPerMeter: number;
  /** 最初にターゲットが見えた時刻 (秒)。見えなければ null */
  firstSight: number | null;
  /** ターゲットが新しく視野に入った回数 (毎分) */
  sightingsPerMin: number;
  /** 「見えているターゲットへ」の選択回数 */
  approachChoices: number;
  /** そのうち、ターゲットが体の正面の視野の外にあった (頭を回していたから見えた) 割合 */
  offFrontShare: number | null;
  /**
   * 「見えているターゲットへ」が、ターゲットを見失って終わった回数のうち、
   * 最後に向かっていた位置が視線の視野の外だった (視線が外れて見失った) 回数。
   * 継続的な注視の限界 (docs/DESIGN_BODY.md §2.2 の注意) の観察用
   */
  lostByLookingAway: number;
  /** 同じく、視線の視野の中なのに見失った (遮蔽・距離など) 回数 */
  lostOther: number;
}

export const FIXATION_BIN_LABELS = ['0.5秒未満', '0.5〜1秒', '1〜2秒', '2〜4秒', '4秒以上'];
const TURNED = (15 * Math.PI) / 180;

export class GazeObserver {
  readonly active: boolean;
  private time = 0;
  private switches = 0;
  private lastLook: number | undefined = undefined;
  private lookSince = 0;
  private readonly fixations: number[] = [];
  private turnedTime = 0;
  private headSum = 0;
  private scans = 0;
  private lastCurrent: unknown = null;
  private seen: Uint8Array | null = null;
  private cellsSeen = 0;
  private distance = 0;
  private firstSight: number | null = null;
  private visibleFood = new Set<string>();
  private sightings = 0;
  private lastDecision: unknown = null;
  private approachChoices = 0;
  private offFront = 0;
  private readonly halfFov: number;
  private lostAway = 0;
  private lostOther = 0;

  constructor(
    private readonly brain: Mind,
    profile: SpeciesProfile,
  ) {
    this.active = brain instanceof DriveBrain && brain.wantsGround;
    this.halfFov = ((profile.senses.fovDeg / 2) * Math.PI) / 180;
  }

  /** decide() の直後 (知覚は頭を動かす前のもの) */
  afterDecide(p: Percept): void {
    if (!this.active) return;
    if (p.ground) {
      if (!this.seen) this.seen = new Uint8Array(65536);
      for (let k = 0; k < p.ground.cells.length; k++) {
        const i = p.ground.cells[k];
        if (p.ground.visible[k] && i < this.seen.length && !this.seen[i]) {
          this.seen[i] = 1;
          this.cellsSeen++;
        }
      }
    }
    const now = new Set<string>();
    for (const o of p.visible) if (o.kind === 'food') now.add(o.id);
    for (const id of now) if (!this.visibleFood.has(id)) this.sightings++;
    if (now.size > 0) this.firstSight ??= p.time;
    this.visibleFood = now;

    const cur = this.brain.current;
    if (cur && cur !== this.lastCurrent && cur.id === 'scan') this.scans++;
    const prev = this.lastCurrent as { id: string; target: { x: number; z: number } | null } | null;
    if (prev && prev !== cur && prev.id === 'eat_visible' && now.size === 0 && prev.target) {
      const gaze = p.heading + (p.head ?? 0);
      const rel = Math.atan2(prev.target.z - p.pos.z, prev.target.x - p.pos.x) - gaze;
      const off = Math.abs(Math.atan2(Math.sin(rel), Math.cos(rel))) > this.halfFov;
      if (off) this.lostAway++;
      else this.lostOther++;
    }
    this.lastCurrent = cur;

    const d = this.brain.lastDecision;
    if (d && d !== this.lastDecision && d.chosen === 'eat_visible') {
      this.approachChoices++;
      let near = null;
      for (const o of p.visible) if (o.kind === 'food' && (!near || o.distance < near.distance)) near = o;
      if (near && Math.abs(near.bearing) > this.halfFov) this.offFront++;
    }
    this.lastDecision = d;
  }

  /** 身体が動いた後 */
  afterMove(dt: number, body: Body): void {
    if (!this.active) return;
    this.time += dt;
    this.distance += body.lastStepDistance;
    const look = body.cmd.look;
    if (look !== this.lastLook) {
      if (this.lastLook !== undefined && look !== undefined) {
        this.switches++;
        this.fixations.push(this.time - this.lookSince);
      }
      this.lastLook = look;
      this.lookSince = this.time;
    }
    const h = Math.abs(body.headAngle);
    if (h >= TURNED) this.turnedTime += dt;
    this.headSum += h * dt;
  }

  summary(): GazeSummary {
    const min = this.time / 60;
    const f = [...this.fixations].sort((a, b) => a - b);
    const bins: GazeSummary['fixationBins'] = [0, 0, 0, 0, 0];
    for (const x of f) bins[x < 0.5 ? 0 : x < 1 ? 1 : x < 2 ? 2 : x < 4 ? 3 : 4]++;
    return {
      switchesPerMin: min > 0 ? this.switches / min : 0,
      fixationMedian: f.length ? f[Math.floor((f.length - 1) / 2)] : null,
      fixationBins: bins,
      headTurnedShare: this.time > 0 ? this.turnedTime / this.time : 0,
      meanHeadDeg: this.time > 0 ? ((this.headSum / this.time) * 180) / Math.PI : 0,
      bodyScansPerMin: min > 0 ? this.scans / min : 0,
      cellsSeen: this.cellsSeen,
      cellsPerMeter: this.distance > 0 ? this.cellsSeen / this.distance : 0,
      firstSight: this.firstSight,
      sightingsPerMin: min > 0 ? this.sightings / min : 0,
      approachChoices: this.approachChoices,
      offFrontShare: this.approachChoices > 0 ? this.offFront / this.approachChoices : null,
      lostByLookingAway: this.lostAway,
      lostOther: this.lostOther,
    };
  }
}

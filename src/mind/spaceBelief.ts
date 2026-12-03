import type { Vec2 } from '../core/types';
import type { Percept } from './perception';

/**
 * (C2a) 空間の特徴の信念 (docs/DESIGN_COORDINATION.md §4.3・§4.4)。
 *
 * 区画ごとに、個体が知覚と運動から得た「物理的な証拠」だけを持つ。「通れる」というラベルは持たない。
 * 通過可能性は、評価するたびに、この証拠とそのときの身体能力・運動方法から求める (src/mind/traversal.ts)。
 * すべて個体自身の推定で、真の世界は使わない (知能は Percept だけを受け取る)。
 *
 * 証拠の種類 (どれも 0〜1 の強さと、最後に得た時刻。時間とともに薄れる):
 * - surface  面がある: 奥行きの光線が当たった位置。面の高さも記録する
 * - ray      視線が通った: 光線が面に当たらずに通り抜けた。**身体が通れる証拠ではない** (見通せるという特徴だけ)
 * - floor    足元が見えた: 地面の高さ近くまで視線が届いた (その場所に、地面近くまで届く面が無い)
 * - passed   身体が通った: 体の中心がその区画にあった (体は障害物と重ならないので、その場所は空いていた)
 * - contact  接触した: 接触の知覚の方向と体の半径から求めた位置
 * - stall    進めなかった: 速さに比べて実際の移動がとても小さかったときの、進行方向のすぐ先
 * 接触や進めなかったことは、通過不能の確定情報ではなく証拠として扱う (評価で重みを付ける)。
 *
 * 区画の大きさ (初期は 0.5m) は記録方法の一部で、評価は区画の証拠を読むだけにしてある。
 * 将来、解像度の変更や、面の位置・向きをそのまま持つ記録 (線分など) に置き換えられるようにする (§4.6 の 2)。
 */
export const SPACE_CHANNELS = ['surface', 'ray', 'floor', 'passed', 'contact', 'stall'] as const;
export type SpaceChannel = (typeof SPACE_CHANNELS)[number];

export const SPACE_CHANNEL_LABELS: Record<SpaceChannel, string> = {
  surface: '面が見えた',
  ray: '視線が通った',
  floor: '足元が見えた',
  passed: '身体が通った',
  contact: '接触した',
  stall: '進めなかった',
};

/** 1 回の観察で加わる証拠の強さと、薄れる時定数 (秒)。仮置き */
const GAIN: Record<SpaceChannel, number> = { surface: 0.5, ray: 0.2, floor: 0.3, passed: 0.5, contact: 0.5, stall: 0.25 };
const TAU: Record<SpaceChannel, number> = { surface: 120, ray: 60, floor: 60, passed: 120, contact: 90, stall: 60 };

/** 外壁など、高さの上限が分からない面の高さとして記録する値 */
export const TALL = 99;

export class SpaceBelief {
  readonly cols: number;
  readonly rows: number;
  private ox: number;
  private oz: number;
  /**
   * (dev.20) 格子の位置が決まったか。'world' は作ったときに施設の中心に置く (既存のモデル)。
   * 'self' は最初に知覚したときの自分の位置を中心に置く (afr。施設の大きさ・位置を使わない。§17)。決まる前の区画は無い (-1)
   */
  private anchored: boolean;
  /**
   * (dev.20) 進めなかった証拠 (stall) を、区画の通過不能の根拠にするか。true は既存のモデル (区画に障害物があるとみなす)。
   * false (afr) は、障害物の位置を表さない「動こうとしたが分からない」として、その区画を「確かに通れる」から外すだけにする
   */
  stallAsObstacle = true;
  /** (dev.20) 証拠が付いた区画の範囲 [最小の列, 最大の列, 最小の行, 最大の行] (表示を知っている範囲に限るため) */
  readonly touchedBounds = { c0: Infinity, c1: -Infinity, r0: Infinity, r1: -Infinity };
  private readonly ev: Record<SpaceChannel, Float32Array>;
  private readonly at: Record<SpaceChannel, Float64Array>;
  /** 面の高さの推定 (最後に見た高さ)。面の証拠が無ければ 0 */
  readonly surfaceHeight: Float32Array;
  /**
   * (dev.18) 区画ごとの、障害物の点の範囲 [最小 x, 最大 x, 最小 z, 最大 z]。面の証拠は光線が当たった点、接触の証拠は触れた体の縁の点
   * (どちらも知覚した位置) から広げる。点が無ければ NaN。証拠の強さ (区画の判定) には使わず、afr の移動の予測で、区画のどこに障害物があるかに使う
   */
  readonly obstacleBox: Float32Array;
  /** 区画ごとに証拠が加わった回数 (表示・観察用) */
  readonly hits: Record<SpaceChannel, Uint16Array>;
  /** 一度でも証拠が付いた区画の数 (観察用) */
  touchedCount = 0;
  private prevPos: Vec2 | null = null;
  private prevSpeed = 0;
  private prevHeading = 0;

  constructor(
    readonly width: number,
    readonly depth: number,
    /** 体の半径 (自分の身体の大きさ。身体能力の記述から) */
    private readonly radius: number,
    readonly cellSize = 0.5,
    /**
     * (afr) 証拠が「今もそのままである」見込みの時定数 (秒)。省略時は上の TAU (C2a と同じ)。
     * 読むたびに呼ぶので、経験で変わる値を返してよい。記録した証拠の強さ自体は消さない
     */
    private readonly tauOf?: (ch: SpaceChannel) => number,
    /** (dev.20) 'world' = 施設の中心に置く (width・depth は施設の大きさ)、'self' = 最初の知覚の自分の位置を中心に置く (width・depth は記憶の容量) */
    readonly anchor: 'world' | 'self' = 'world',
  ) {
    this.cols = Math.ceil(width / cellSize);
    this.rows = Math.ceil(depth / cellSize);
    this.ox = -width / 2;
    this.oz = -depth / 2;
    this.anchored = anchor === 'world';
    const n = this.cols * this.rows;
    this.ev = Object.fromEntries(SPACE_CHANNELS.map((c) => [c, new Float32Array(n)])) as Record<SpaceChannel, Float32Array>;
    this.at = Object.fromEntries(SPACE_CHANNELS.map((c) => [c, new Float64Array(n).fill(-Infinity)])) as Record<SpaceChannel, Float64Array>;
    this.hits = Object.fromEntries(SPACE_CHANNELS.map((c) => [c, new Uint16Array(n)])) as Record<SpaceChannel, Uint16Array>;
    this.surfaceHeight = new Float32Array(n);
    this.obstacleBox = new Float32Array(4 * n).fill(NaN);
  }

  /** (dev.18) 区画 i の障害物の点の範囲を、知覚した点 q まで広げる */
  private extendBox(i: number, q: Vec2): void {
    const b = this.obstacleBox;
    const k = 4 * i;
    if (Number.isNaN(b[k])) {
      b[k] = b[k + 1] = q.x;
      b[k + 2] = b[k + 3] = q.z;
      return;
    }
    b[k] = Math.min(b[k], q.x);
    b[k + 1] = Math.max(b[k + 1], q.x);
    b[k + 2] = Math.min(b[k + 2], q.z);
    b[k + 3] = Math.max(b[k + 3], q.z);
  }

  /** (dev.18) 区画 i の障害物の点の範囲 (無ければ null) */
  obstacleRange(i: number): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
    const b = this.obstacleBox;
    const k = 4 * i;
    if (Number.isNaN(b[k])) return null;
    return { minX: b[k], maxX: b[k + 1], minZ: b[k + 2], maxZ: b[k + 3] };
  }

  get size(): number {
    return this.cols * this.rows;
  }

  /** (dev.20) 記憶に使っているメモリ (バイト。区画ごとの配列の合計) */
  memoryBytes(): number {
    let b = this.surfaceHeight.byteLength + this.obstacleBox.byteLength;
    for (const ch of SPACE_CHANNELS) b += this.ev[ch].byteLength + this.at[ch].byteLength + this.hits[ch].byteLength;
    return b;
  }

  /** (dev.20) 格子の範囲 (容量の端。表示・観察用。判断には使わない) */
  extent(): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
    if (!this.anchored) return null;
    return { minX: this.ox, maxX: this.ox + this.cols * this.cellSize, minZ: this.oz, maxZ: this.oz + this.rows * this.cellSize };
  }

  cellOf(p: Vec2): number {
    if (!this.anchored) return -1;
    const c = Math.floor((p.x - this.ox) / this.cellSize);
    const r = Math.floor((p.z - this.oz) / this.cellSize);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return -1;
    return r * this.cols + c;
  }

  cellCenter(i: number): Vec2 {
    const c = i % this.cols;
    const r = Math.floor(i / this.cols);
    return { x: this.ox + (c + 0.5) * this.cellSize, z: this.oz + (r + 0.5) * this.cellSize };
  }

  /** 今の証拠の強さ (時間で薄れたもの) */
  evidence(ch: SpaceChannel, i: number, time: number): number {
    const t = this.at[ch][i];
    if (t === -Infinity) return 0;
    return this.ev[ch][i] * Math.exp(-(time - t) / (this.tauOf ? this.tauOf(ch) : TAU[ch]));
  }

  /** この区画に、どれかの証拠が一度でも付いたか (評価を省くため) */
  touched(i: number): boolean {
    for (const ch of SPACE_CHANNELS) if (this.at[ch][i] !== -Infinity) return true;
    return false;
  }

  /** 時刻 since より後に、どれかの証拠が加わったか */
  updatedSince(i: number, since: number): boolean {
    for (const ch of SPACE_CHANNELS) if (this.at[ch][i] > since) return true;
    return false;
  }

  /** 最後に証拠を得た時刻 (無ければ -Infinity) */
  lastTime(ch: SpaceChannel, i: number): number {
    return this.at[ch][i];
  }

  /** (afr) 証拠が加わるたびに呼ぶ (再確認と、判断できるようになった区画の記録に使う)。既存のモデルでは使わない */
  listener: ((ch: SpaceChannel, i: number, time: number) => void) | null = null;

  /** (afr) 知覚と記憶が食い違ったときに、その証拠を弱める */
  revise(ch: SpaceChannel, i: number, time: number, factor: number): void {
    this.weaken(ch, i, time, factor);
    // 面が無くなったと分かった区画では、面の点の範囲も今の知覚から作り直す
    if (ch === 'surface') this.obstacleBox.fill(NaN, 4 * i, 4 * i + 4);
  }

  private add(ch: SpaceChannel, i: number, time: number, gain = GAIN[ch]): void {
    if (i < 0) return;
    this.listener?.(ch, i, time);
    if (!this.touched(i)) {
      this.touchedCount++;
      const c = i % this.cols;
      const r = Math.floor(i / this.cols);
      const tb = this.touchedBounds;
      if (c < tb.c0) tb.c0 = c;
      if (c > tb.c1) tb.c1 = c;
      if (r < tb.r0) tb.r0 = r;
      if (r > tb.r1) tb.r1 = r;
    }
    const cur = this.evidence(ch, i, time);
    this.ev[ch][i] = 1 - (1 - cur) * (1 - gain);
    this.at[ch][i] = time;
    if (this.hits[ch][i] < 65535) this.hits[ch][i]++;
  }

  /** 反対の証拠で弱める (身体が占めた区画では、面・接触・進めなかった証拠が弱まる) */
  private weaken(ch: SpaceChannel, i: number, time: number, factor: number): void {
    if (i < 0 || this.at[ch][i] === -Infinity) return;
    this.ev[ch][i] = this.evidence(ch, i, time) * factor;
    this.at[ch][i] = time;
  }

  /** 知覚と自分の運動 (固有感覚) から更新する */
  observe(p: Percept): void {
    const t = p.time;
    if (!this.anchored) {
      // (dev.20) 最初の知覚の自分の位置を中心に置く (区画の境目は座標の 0.5m 刻みにそろえる)
      this.ox = Math.round((p.pos.x - this.width / 2) / this.cellSize) * this.cellSize;
      this.oz = Math.round((p.pos.z - this.depth / 2) / this.cellSize) * this.cellSize;
      this.anchored = true;
    }
    // 面と視線: 光線が当たった位置に「面がある」、手前の区間に「視線が通った」。
    // 「視線が通った」は通過可能性の評価に使わない (表示・観察用) ので、負荷を抑えるため 0.2 秒ごとに記録する
    const markRays = Math.round(p.time / p.dt) % 4 === 0;
    if (p.surfaces) {
      for (const r of p.surfaces.rays) {
        const a = p.heading + r.bearing;
        const cos = Math.cos(a);
        const sin = Math.sin(a);
        const end = !markRays ? 0 : r.height === null ? r.distance : r.distance - 0.1;
        let last = -1;
        for (let d = this.cellSize * 0.5; d < end; d += this.cellSize * 0.5) {
          const i = this.cellOf({ x: p.pos.x + cos * d, z: p.pos.z + sin * d });
          if (i !== last) this.add('ray', i, t);
          last = i;
        }
        if (r.height !== null) {
          const i = this.cellOf({ x: p.pos.x + cos * (r.distance + 0.05), z: p.pos.z + sin * (r.distance + 0.05) });
          if (i >= 0) {
            this.add('surface', i, t);
            this.surfaceHeight[i] = Math.min(TALL, r.height);
            this.extendBox(i, { x: p.pos.x + cos * r.distance, z: p.pos.z + sin * r.distance });
          }
        }
      }
    }
    // 足元が見えた区画
    if (p.floor) {
      // (dev.20) 区画の中心の座標で受け取る (施設の格子の番号を自分の格子に読み替えない)
      const f = p.floor;
      for (let k = 0; k < f.cells.length; k++) {
        if (!f.visible[k]) continue;
        this.add('floor', this.cellOf({ x: f.xs[k], z: f.zs[k] }), t);
      }
    }
    // 身体が通った: 体が占めている区画 (体の中心から半径以内の区画の中心)
    const moved = this.prevPos ? Math.hypot(p.pos.x - this.prevPos.x, p.pos.z - this.prevPos.z) : 0;
    if (moved > 0.01 || !this.prevPos) {
      // 体の中心がある区画だけを数える (体の円は隣の区画にもかかるが、そこに面がある部分まで「通った」ことにはならない)
      for (const i of [this.cellOf(p.pos)]) {
        this.add('passed', i, t);
        for (const ch of ['surface', 'contact', 'stall'] as const) this.weaken(ch, i, t, 0.5);
      }
    }
    // 接触した: 触れた方向に体の半径だけ離れた位置
    if (p.touch?.contact && p.touch.bearing !== null) {
      const a = p.heading + p.touch.bearing;
      const i = this.cellOf({ x: p.pos.x + Math.cos(a) * (this.radius + 0.1), z: p.pos.z + Math.sin(a) * (this.radius + 0.1) });
      this.add('contact', i, t);
      // 触れたのは体の縁 (触れた方向に体の半径)
      if (i >= 0) this.extendBox(i, { x: p.pos.x + Math.cos(a) * this.radius, z: p.pos.z + Math.sin(a) * this.radius });
    }
    // 進めなかった: 前のステップの速さに比べて、実際の移動がとても小さい
    if (this.prevPos && this.prevSpeed > 0.3 && moved < 0.35 * this.prevSpeed * p.dt) {
      const a = this.prevHeading;
      this.add('stall', this.cellOf({ x: p.pos.x + Math.cos(a) * (this.radius + 0.25), z: p.pos.z + Math.sin(a) * (this.radius + 0.25) }), t);
    }
    this.prevPos = p.pos;
    this.prevSpeed = p.speed ?? 0;
    this.prevHeading = p.heading;
  }

  /** 中心が点 p から距離 rad 以内にある区画 */
  cellsWithin(p: Vec2, rad: number): number[] {
    const out: number[] = [];
    const cs = this.cellSize;
    const c0 = Math.floor((p.x - rad - this.ox) / cs);
    const c1 = Math.floor((p.x + rad - this.ox) / cs);
    const r0 = Math.floor((p.z - rad - this.oz) / cs);
    const r1 = Math.floor((p.z + rad - this.oz) / cs);
    for (let r = Math.max(0, r0); r <= Math.min(this.rows - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(this.cols - 1, c1); c++) {
        const x = this.ox + (c + 0.5) * cs;
        const z = this.oz + (r + 0.5) * cs;
        if ((x - p.x) ** 2 + (z - p.z) ** 2 <= rad * rad) out.push(r * this.cols + c);
      }
    }
    return out;
  }
}

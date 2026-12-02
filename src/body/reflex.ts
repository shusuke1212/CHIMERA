/**
 * (AF-1) 感覚にもとづく速さの制限反射 (docs/DESIGN_AFFORDANCE.md §4.3)。
 *
 * 入力は個体自身の感覚だけ:
 * - 視覚の奥行き (視野の中の光線ごとの、最初の面までの距離と高さ。知覚と同じ源)
 * - 接触 (直前のステップで触れた方向)
 * 真の世界の地形は問い合わせない (このモジュールは World を import しない。tests/architecture.test.ts で検査)。
 *
 * 反射がするのは「止まりきれない速さを減らす」ことだけで、進む向きは変えない。
 * 証拠の無い方向 (視野の外・光線が何にも当たらなかった) は「分からない」だけで、危険としては扱わない (未知と危険を区別する)。
 */

/** 身体が受け取る感覚 (知覚の奥行きの光線と同じ形。body は mind に依存しないので、ここで形だけを定める) */
export interface BodySense {
  /** 感じたときの体の向き (世界座標の角度)。光線の bearing はこの向きに対する角度 */
  heading: number;
  /** 視野の中の光線。height は当たった面の高さ (外壁は Infinity)、何にも当たらなければ null */
  rays: readonly { bearing: number; distance: number; height: number | null }[];
}

export interface ReflexInput {
  /** 動く向き (世界座標の角度、rad)。後退なら体の向きの反対 */
  motionAngle: number;
  /** 体の半径 (m) */
  radius: number;
  /** 減速の能力 (m/s²) */
  accel: number;
  /** 感じてから減速が効き始めるまでの遅れ (s)。身体の制御の 1 ステップ分 (その間は今の速さで進む) */
  latency: number;
  /** 越えられる段差 (m)。これより高い面を障害として扱う */
  stepHeight: number;
  /** 視覚の奥行き。無ければ視覚の証拠なし */
  sense: BodySense | null;
  /** 触れている方向 (世界座標の角度、rad)。触れていなければ null */
  contactAngle: number | null;
}

/** 接触の手前に残す余裕 (m)。仮置き */
export const REFLEX_MARGIN = 0.05;

/**
 * 動く向きに沿って、体 (半径 r の円) が面に触れるまでに進める距離。
 * 面の点 (距離 D・向き φ) について、動く向きとのずれ Δ = φ − 動く向き、横のずれ lat = D sinΔ が r 未満なら、
 * 触れるまでの距離 = D cosΔ − √(r² − lat²)。証拠の無いときは Infinity (分からない = 制限しない)。
 */
export function freeDistance(input: ReflexInput): number {
  const { motionAngle: m, radius: r, sense, stepHeight } = input;
  let free = Infinity;
  const consider = (angle: number, d: number) => {
    const delta = angle - m;
    const along = d * Math.cos(delta);
    const lat = d * Math.sin(delta);
    if (along <= 0 || Math.abs(lat) >= r) return;
    free = Math.min(free, along - Math.sqrt(r * r - lat * lat));
  };
  if (sense) for (const ray of sense.rays) if (ray.height !== null && ray.height > stepHeight) consider(sense.heading + ray.bearing, ray.distance);
  // 触れている面は、触れた方向に体の半径の距離にある
  if (input.contactAngle !== null) consider(input.contactAngle, r);
  return free;
}

/**
 * 反射が許す速さの上限 (m/s、向きを問わない大きさ)。止まる能力 (加速度 a) と遅れ (τ) で、残りの距離 d の中で止まれる速さ:
 * v τ + v² / 2a = d を解いた v = −a τ + √((a τ)² + 2 a d)。証拠が無ければ Infinity。
 */
export function reflexSpeedLimit(input: ReflexInput): number {
  const free = freeDistance(input);
  if (!Number.isFinite(free)) return Infinity;
  const d = Math.max(0, free - REFLEX_MARGIN);
  const at = input.accel * input.latency;
  return Math.max(0, -at + Math.sqrt(at * at + 2 * input.accel * d));
}

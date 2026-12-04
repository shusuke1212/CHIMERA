import { wrapAngle } from '../core/math';
import type { Rng } from '../core/rng';
import type { Vec2 } from '../core/types';
import type { MotorCommand } from '../body/body';
import type { SpeciesProfile } from '../species/profiles';
import { AF, AfBrain, stopDistance, type AfAction, type AfCandidate, type AfChangeReason, type AfKind, type SpeedLevel } from './afBrain';
import type { BrainContext } from './brain';
import type { DriveInput } from './drives';
import type { QLearner } from './learner';
import type { OptionId } from './options';
import type { Percept } from './perception';
import { SpaceBelief, TALL, type SpaceChannel } from './spaceBelief';
import { TRAVERSAL, assessCell, type CellAssessment } from './traversal';
import type { AttentionField } from './attention';

/**
 * (afr) AF 系の再設計の研究用モデル (docs/DESIGN_AFR.md)。研究仮説の実装で、評価理論の妥当性は検証の対象。
 *
 * 知覚 → 記憶 (内容と「今もそのままである」見込みを分ける) → 身体的に可能な行動の候補 → 評価 (内部状態の全体のずれ) → 行動の継続・変更 → 身体命令
 *
 * - 候補は AF-3 と同じ集合 (向き × 速さ・下がる・その場で向きを変える・止まって見る・休む)。状況で出し入れせず、餌の方向の候補も足さない (§11.3)。
 * - 運動は、信念で確かに通れる範囲の中だけで成り立つ。未知の区画には入らない。未知を確率の固定値で埋めない (§11.4)。
 * - 行動の価値 = 何もしなかった場合と比べて、内部状態の全体のずれ D がどれだけ減るか (時間あたり。§4・§11.2)。
 *   D = (Σ w·dⁿ)^(1/m)。d は疲労・エネルギーの不足・好奇心の設定値からのずれ。固定の優先順位や、最大の欲求だけで決めることはしない。
 * - 好奇心は独立した内部状態 (時間とともに上がる)。満たすのは「新しく分かったこと」(判断できなかった区画が判断できるようになった・変化が分かった) だけ。
 * - 予測 (分かる量・進める距離・エネルギーの消費) と信念 (変わりやすさ) を、同じ試行の中の結果で補正する。行動の価値は学習しない (§6・§11.5)。
 * - 判断の材料は知覚と自分の記憶・身体の記述だけ。`ctx.rng` 以外の ctx (真の世界を問い合わせる機能) は使わない。
 */

/** 仮置きの数値 (docs/DESIGN_AFR.md §2.2・§4.1・§11.4)。研究用の感度の確認のため、スクリプトから変えられる */
export const AFR = {
  /** 駆動関数 D = (Σ w·dⁿ)^(1/m) (Keramati & Gutkin 2014 の形。値は仮置き) */
  n: 4,
  m: 3,
  w: { energy: 1, fatigue: 1, curiosity: 1 },
  /** 価値の基準: 'rate' = 時間あたり (既定)、'total' = 行動全体 (短い行動が有利になるかを確かめる比較用) */
  valueBasis: 'rate' as 'rate' | 'total',
  /** 評価の周期 (秒)。足元の知覚の更新 (0.2 秒) に合わせる。行動の長さは決めない */
  evaluateEvery: 0.2,
  /**
   * 選ぶときの温度と、変更に必要な価値の差 (どちらも、その時点の候補の価値の幅に対する割合)。
   * 変更の差は温度の 3 倍: 確率的に選んだ直後に、選択の揺らぎの範囲の差で取り消さないため (選ばれやすさの比で約 20 倍の差)
   */
  switchMargin: 0.3,
  temperature: 0.1,
  /** 変わりやすさの初期値 (1 回分の経験として足す: 起きた回数 / 経過時間 (秒))。面・床などの構造と、食べ物として知覚した物体 */
  volatilityPrior: { structure: { events: 1, time: 600 }, food: { events: 1, time: 120 } },
  /** 好奇心の満たされ方の倍率 (1 = 1 か所から足元が見える範囲を判断しきると好奇心 1 が満たされる。感度の確認用) */
  curiosityScale: 1,
  /** 判断できるようになった区画あたり、食べ物を見つける見込みの事前の値 (1 回分の経験として足す: 見つけた数 / 区画数)。§11.4 の 1 */
  foodFindPrior: { found: 1, cells: 400 },
  /** 食べ物 1 個で得られるエネルギー (最大に対する割合) の生まれつきの見込み (1 回分の経験として足す)。§11.4 の 2 */
  foodGainPrior: 0.2,
  /** 予測の補正の事前の重み (予測どおりだったとみなす量): 区画数、距離 (m)、エネルギーの消費 (代謝の秒数) */
  calib: { cells: 10, meters: 1, energySeconds: 5 },
  /** 情報の見込みの光線の数と、移動中の見る位置の間隔 (m) */
  viewRays: 24,
  viewpointSpacing: 2,
  /** 足元が見える距離 (m)。自分の知覚の性質 (agent.ts の FLOOR_RANGE と同じ) */
  floorRange: 6,
  /** 口が届く距離 (体の半径の外側、m)。身体の記述 (agent.ts の EAT_REACH と同じ) */
  eatReach: 0.4,
  /** 食べ物に届くかを確かめる情報: 食べ物までの間の幅と、食べ物の周り (m) */
  corridor: 0.75,
  foodSurround: 1.5,
  /** これより短い移動は成り立たない (m) */
  minMove: 0.1,
  /** 見通せない面の証拠がこれ以上ある区画を視線が通り抜けたら「変わった」(再確認) */
  changeEvidence: 0.5,
  /** 観察用の区分の目安 (判断には使わない): 欲求のずれがこれ以上なら「理由はあった」 */
  needObserve: 0.5,
  /**
   * (dev.16) 情報獲得の予測の方式 (§14)。
   * 'sightline' = 自分の目の高さと、記憶している面の高さから、地面への視線が通るかで「識別できる区画」を予測する (既定)。
   * 'v1' = dev.15 の方式 (視線が通った証拠の連なりだけで数え、面の高さによる死角を考えない)。修正前の再現・比較用
   */
  infoModel: 'sightline' as 'sightline' | 'v1',
  /** (dev.16) 検証用: 候補ごとに、識別できると予測した区画と死角とした区画、見る位置を記録する (判断には使わない。既定 OFF) */
  keepViews: false,
  /**
   * (dev.16) 発見の見込みの方式 (§14)。
   * 'searched' = 識別できる条件で見た (足元が見えた) のに無かった区画と、見つけた数から、存在の見込みを推定する。見つけた餌に届いた割合も経験から推定する (既定)。
   * 'v1' = dev.15 の方式 (判断できるようになった区画の数で割る。見つけた餌には必ず届くとみなす)。修正前の再現・比較用
   */
  findModel: 'searched' as 'searched' | 'v1',
  /** 自分の足元の知覚の性質: 地面近くのこの高さの点が見えれば、その区画の足元が見える (perception の groundView と同じ。m) */
  groundSightHeight: 0.2,
  /** 見つけた食べ物に届く見込みの事前の値 (1 回分の経験: 届いた数 / 見つけた数。何も知らない半々) */
  reachPrior: { reached: 1, found: 2 },
  /**
   * (dev.17) 身体の感覚の扱い (§15)。
   * 'held' = 命令した速さと実際の速さの差 (固有感覚) から「体がこの向きへ進めない」ことを知覚し、
   * その知覚を今の状況の認識と、この場所からの移動の予測 (確かに進める距離) に使う (既定)。
   * 'v1' = dev.16 の方式 (止まったことは、一定時間後に今の行動を終えることにだけ使う)。修正前の再現・比較用
   */
  bodySense: 'held' as 'held' | 'v1',
  /** 進めないと感じた所の知覚を保つ範囲: 体の外側でこの距離 (m) より離れたら、今の状況の知覚ではなくなる (traversal の nearMargin と同じ) */
  heldRange: 0.4,
  /**
   * (dev.18) 移動の予測で、確かに進める距離をどう求めるか (§16)。
   * 'body' = 体の中心線の上の区画に加えて、体の幅 (半径) に入る障害物までの距離で制限する (既定)。障害物の位置は、今見えている面は
   *   視覚の点 (身体の反射と同じ光線) をそのまま使い、今見えていない区画は記憶 (空間の信念) の区画の中で知覚した点の範囲を使う。
   * 'v1' = dev.17 の方式 (体の中心線の上の区画だけを調べる)。修正前の再現・比較用
   * 'located' = (dev.23、§21) 'body' のうち、中心線の区画の判定で、面の位置を知覚している区画 (区画の中で知覚した障害物の点の範囲がある区画) の
   *   面の証拠を通過不能に数えない。その面は、知覚した点の位置と体の幅だけで判断する (区画 0.5m の粗さで、体より広い隙間を塞がない。KI-21)。
   *   接触・進めなかった証拠・まだ分からない区画で止めることは変えない。面の位置を知覚していない区画の面の証拠は、従来どおり区画で判断する (既定)
   */
  reachModel: 'located' as 'located' | 'body' | 'v1',
  /**
   * (dev.20) 空間の記憶の格子をどこに置くか (§17.1)。
   * 'self' = 最初に知覚したときの自分の位置を中心に、記憶の容量 (memoryExtent 四方) の格子を置く (既定)。施設の大きさ・外周の位置を使わない。
   *   外壁も他の面と同じに知覚と接触で記録される。容量の外は「記録できない (分からない)」で、障害物にも「何も無い」にもしない
   * 'world' = dev.18 まで (施設の大きさの格子。外周を最初から知っているのと同じ。KI-15)
   */
  memoryModel: 'self' as 'self' | 'world',
  /** (dev.20) 記憶の容量 (m 四方)。施設の大きさとは関係のない、個体の記憶の大きさ (仮置き。変更できる) */
  memoryExtent: 64,
  /**
   * (dev.20) 進めなかった経験 (速さが落ちた・止まった) の扱い (§17.2)。
   * 'tried' = 障害物の位置の証拠にしない。その区画を「動こうとしたが分からない」として「確かに通れる」から外す (既定)。
   *   未探索 (証拠が無い) と、動こうとして分からなかった (進めなかった証拠がある) は、記憶の上で区別される
   * 'obstacle' = dev.18 まで (区画に障害物があるとみなし、位置の分からないものは区画の中心にあると推定する)
   */
  stallModel: 'tried' as 'tried' | 'obstacle',
  /**
   * (dev.21) 情報の予測と、実際の視線・観察の整合 (§18)。
   * 'aligned' = 移動の予測では、各地点で進む向きの視野 (視野角の範囲) だけを数える (頭を振って見回す時間は移動の時間に入っていないため)。
   *   止まって見る・向きを変える・休むは、頭を振って見回す (その時間を所要時間に入れる。dev.20 と同じ)。
   *   頭の注意 (どこを見るか) の不確かさは、afr 自身の空間の記憶と同じ予測 (今の位置から識別できると見込む区画・再確認の見込み) から求める (既定)。
   * 'v1' = dev.20 まで (移動の各地点でも頭を振って見回した分の情報を数える。注意は別の 1m の空間の知識を使う。KI-16)
   * 'held' = (dev.22、§19) 'aligned' に加えて、止まって見る・休む・向きを変えるでも、頭を振って見回すとは見込まない。
   *   これらの行動は視線の命令を持たず、視線は注意に任されている。注意の見る方向 (世界座標) は保たれ、頭は回せる範囲の端までしか追わない。
   *   そこで、今の視線から、行動の終わりの体の向きで注意の見る方向へ頭を回した視線までの範囲 (の視野) だけを数える (既定)。
   *   向きを変えるの所要時間は体が回る時間だけにする (頭を振る時間を入れない)
   */
  gazeModel: 'held' as 'held' | 'aligned' | 'v1',
  /**
   * (dev.22、§19.3) 面の直後の、中身の分からない区画 (何の証拠も無い区画) の予測。
   * 'continued' = 面がその区画まで続いているかもしれない (面の位置は区画の中で分からない) ので、識別できるとは予測しない (死角とする。既定)。
   *   知覚の光線は面の手前の側にしか当たらず、面が続く区画の足元は見えないので、識別できると予測すると同じ予測が繰り返される
   * 'v1' = dev.21 まで (そこまで視線が通れば、その区画自体は識別できるとみなす)
   * 'sightline' = (dev.23、§21) 隣に面があることだけでは識別できないとしない。見る位置からその区画の足元 (中心) への視線が、どの隣の区画から
   *   その区画に入るかを調べ、入ってくる側の区画に面の証拠がある (またはその区画自身が、面が続いているかもしれない中身の分からない区画である)
   *   ときだけ、面がこの区画に続いて視線を遮るかもしれないとして識別できないとする (既定)。反対側・横から見るときは、面が続いていても
   *   その面か足元が見えるので、通常の視線の見積もりで判断する (KI-20)
   * 'entry' = (dev.24、§24.3) 'sightline' のうち、視線が見る位置の区画 (自分のいる区画) から入るときも、その区画に面の証拠があれば
   *   識別できないとする (既定)。'sightline' は自分の区画を調べず、壁に体を寄せたとき、自分の区画の中の面の向こうの区画を識別できると予測し続けた
   */
  behindSurface: 'entry' as 'entry' | 'sightline' | 'continued' | 'v1',
  /**
   * (dev.24、§24.1) 見つけた食べ物に届く見込み (reachRate) の経験の数え方 (KI-24)。
   * 'attempted' = 目指した (選んだ行動の食べる見込みの対象にした) 食べ物の結果だけを数える (既定)。
   *   届いた: 食べた。届かなかった: その食べ物を目指した行動が、身体的に進めなくなって終わった (infeasible・edge)、
   *   または道筋の上で届く見込みの行動を最後まで続けたのに食べられなかった (食べ物が無いと分かった場合を除く)。
   *   他の候補が上回って変えた (動機の変化など。better・event) ・1 つ先の行動の途中で終わった・試行が終わった は、結果を数えない。
   *   目指さなかった食べ物は数えない。同じ食べ物は 1 回だけ数え、届かなかった後で食べたら届いたにする
   * 'v1' = dev.23 まで (見つけた食べ物をすべて分母にする。目指さなかった食べ物も届かなかったに数える)
   */
  reachCount: 'attempted' as 'attempted' | 'v1',
  /**
   * (dev.24、§24.2) まだ見ていない食べ物のための情報 (inst) の、時間あたりの評価の時間 (KI-25)。
   * 'travel' = inst は食べたときの改善 (空腹の解消) の期待値なので、その時間に「見つけた後に食べ物へ行く時間の見込み」を足す (既定)。
   *   未発見の食べ物: その行動で新しく見る区画への、その区画が見える最も近い見る位置からの距離の平均 ÷ 歩く速さ。
   *   届くか分からない見えている食べ物: 行動の終わりの位置から、記憶している食べ物の位置までの距離 ÷ 歩く速さ。
   *   好奇心の情報 (見つけること・分かること自体の価値) と、その他の項の時間は変えない (行動の時間だけ)
   * 'v1' = dev.23 まで (inst も行動の時間だけで割る)
   */
  instTime: 'travel' as 'travel' | 'v1',
};

/**
 * (dev.19) afr の段階ごとの設定 (比較基準の固定)。修正のたびに新しい段階を足し、以前の段階はここで再現できる状態を保つ。
 * 'dev18' = dev.18 時点の既定 (段階 1 で比較基準として固定。指紋は tests/afr.test.ts で検査)
 */
export type AfrStage = 'dev15' | 'dev16' | 'dev17' | 'dev18' | 'dev20' | 'dev21' | 'dev22' | 'dev23' | 'dev24';
type AfrStageFlags = Pick<typeof AFR, 'infoModel' | 'findModel' | 'bodySense' | 'reachModel' | 'memoryModel' | 'stallModel' | 'gazeModel' | 'behindSurface' | 'reachCount' | 'instTime'>;
const V1 = { reachCount: 'v1', instTime: 'v1' } as const;
const OLD = { memoryModel: 'world', stallModel: 'obstacle', gazeModel: 'v1', behindSurface: 'v1', ...V1 } as const;
export const AFR_STAGES: Record<AfrStage, AfrStageFlags> = {
  dev15: { infoModel: 'v1', findModel: 'v1', bodySense: 'v1', reachModel: 'v1', ...OLD },
  dev16: { infoModel: 'sightline', findModel: 'searched', bodySense: 'v1', reachModel: 'v1', ...OLD },
  dev17: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'v1', ...OLD },
  dev18: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'body', ...OLD },
  /** 段階 2: 施設に依存しない空間の記憶と、進めなかった経験を障害物の位置にしない */
  dev20: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'body', memoryModel: 'self', stallModel: 'tried', gazeModel: 'v1', behindSurface: 'v1', ...V1 },
  /** 段階 3: 情報の予測を実際の視線・観察の時間に合わせる */
  dev21: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'body', memoryModel: 'self', stallModel: 'tried', gazeModel: 'aligned', behindSurface: 'v1', ...V1 },
  /** 段階 3 の追加: 止まって見る・休む・向きを変えるの予測を、実際に起きる視線に合わせる */
  dev22: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'body', memoryModel: 'self', stallModel: 'tried', gazeModel: 'held', behindSurface: 'continued', ...V1 },
  /** (dev.23、§21) 面の側から入る視線だけで面の隣の区画を識別できないとし (KI-20)、面の位置を知覚した区画は体の幅で通れるかを判断する (KI-21) */
  dev23: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'located', memoryModel: 'self', stallModel: 'tried', gazeModel: 'held', behindSurface: 'sightline', ...V1 },
  /** (dev.24、§24) 届く見込みを目指した食べ物の結果だけで数え (KI-24)、まだ見ていない食べ物のための情報の時間に行く時間を足す (KI-25)。KI-20 の判定で自分の区画も調べる */
  dev24: { infoModel: 'sightline', findModel: 'searched', bodySense: 'held', reachModel: 'located', memoryModel: 'self', stallModel: 'tried', gazeModel: 'held', behindSurface: 'entry', reachCount: 'attempted', instTime: 'travel' },
};
/** AFR を指定した段階の設定にする (比較・検証用)。戻すときに使う、変更前の値を返す */
export function setAfrStage(stage: AfrStage): AfrStageFlags {
  const prev = { infoModel: AFR.infoModel, findModel: AFR.findModel, bodySense: AFR.bodySense, reachModel: AFR.reachModel, memoryModel: AFR.memoryModel, stallModel: AFR.stallModel, gazeModel: AFR.gazeModel, behindSurface: AFR.behindSurface, reachCount: AFR.reachCount, instTime: AFR.instTime };
  Object.assign(AFR, AFR_STAGES[stage]);
  return prev;
}

/** (dev.18) 体の幅の予測で今の知覚の面の点を使う範囲 (m)。移動の予測の最大の距離 (AF.probeMax) に体の半径の分の余裕 */
const AFR_PROBE_RANGE = 9;

export type AfrTerm = 'cost' | 'rest' | 'info' | 'eat' | 'inst';

export const AFR_TERM_LABELS: Record<AfrTerm, string> = {
  cost: '身体の負担 (エネルギー・疲労)',
  rest: '休息 (疲労の回復・代謝)',
  info: '好奇心 (新しく分かる見込み)',
  eat: '食べる見込み',
  inst: '空腹のための情報',
};

/** 候補ごとの afr の評価 (表示・記録用) */
export interface AfrDetail {
  /** 見込みの所要時間 (秒。次の移動を含む) と進む距離 (m、補正後) */
  T: number;
  L: number;
  /** 判断できるようになると見込む区画 (補正前) と、変わっていたと分かる見込み (再確認) */
  cells: number;
  recheck: number;
  /** 補正後の「新しく分かる」見込み */
  expected: number;
  /** D の減り方の内訳 (何もしなかった場合との差。順に積んだ差なので合計は total に一致) */
  gains: Record<AfrTerm, number>;
  total: number;
  /** 食べる見込みの対象と、その確からしさ (存在の見込み)。via: この行動の中 / 次の移動で */
  eat: { id: string; p: number; via: 'path' | 'next' } | null;
  /**
   * (dev.16) 情報の予測の根拠 (§14.1): 識別できると予測した区画のうち、見通せると分かっている区画を通して足元が見える (clear) /
   * 中身の分からない区画の手前の 1 区画 (frontier)、記憶している面の高さによる死角で数えなかった区画 (shadow)
   */
  basis?: { clear: number; frontier: number; shadow: number };
  /** (dev.16) まだ見ていない所で食べ物を見つける見込み: 新しく見る区画 (補正後)、見つかる見込み、届く見込み、食べたときの改善 (動機) */
  find?: { n: number; pFind: number; pReach: number; stake: number; travel?: number } | null;
  /** (dev.24) inst のうち、届くか分からない見えている食べ物のための情報の分と、その食べ物へ行く時間の見込み (instTime = 'travel' のとき) */
  instRel?: { value: number; travel: number };
  /** (検証用、AFR.keepViews のときだけ) 予測した区画・死角とした区画・見る位置 */
  views?: { cells: number[]; shadow: number[]; points: Vec2[] };
}

export type AfrEnd = 'completed' | 'edge' | 'better' | 'infeasible' | 'event' | 'ate';
export const AFR_ENDS: AfrEnd[] = ['completed', 'edge', 'better', 'infeasible', 'event', 'ate'];
export const AFR_END_LABELS: Record<AfrEnd, string> = {
  completed: '見込みの終わりに達した',
  edge: '確かに通れる範囲の端に着いた',
  better: '他の候補の価値が上回った',
  infeasible: '身体的に成り立たなくなった',
  event: '予測と違う知覚の後の評価で変えた',
  ate: '食べた',
};

/** 止まる・休むを選んだ理由の区分 (§4.3。選んだ時点の判断) */
export type AfrStop = 'noReason' | 'noProspect' | 'outweighed';
export const AFR_STOPS: AfrStop[] = ['noReason', 'noProspect', 'outweighed'];
export const AFR_STOP_LABELS: Record<AfrStop, string> = {
  noReason: '動く理由が無かった',
  noProspect: '理由はあったが、満たせる見込みのある移動が無かった',
  outweighed: '見込みのある移動はあったが、評価で負けた',
};

export interface FoodBelief {
  id: string;
  /** 推定位置 (見えたときの推定の平均) */
  pos: Vec2;
  firstSeen: number;
  lastSeen: number;
  seen: number;
  /** 見えるはずの所に無かった (内容は残し、存在の見込みを 0 にする) */
  gone: boolean;
}

/** 1 つの行動の予測と結果 (選んだ時点の理由と、実際の結果を分けて持つ) */
export interface AfrRecord {
  kind: AfKind;
  key: string;
  start: number;
  /** 選んだ時点: 主な理由 (D の減り方の最も大きい項)、止まる・休むの区分、予測 */
  reason: AfrTerm | 'none';
  stop: AfrStop | null;
  pred: { T: number; L: number; cells: number; recheck: number; eatP: number };
  /** (dev.24) 目指した食べ物 (食べる見込みの対象。道筋の上か、1 つ先か) */
  target?: { id: string; via: 'path' | 'next' };
  /** 結果 */
  end?: AfrEnd;
  real?: { T: number; L: number; cells: number; ate: boolean };
}

export interface AfrSummary {
  selections: Record<AfKind, number>;
  reasons: Record<AfrTerm | 'none', number>;
  stops: Record<AfrStop, number>;
  ends: Record<AfrEnd, number>;
  /** 予測と結果 (区画: 補正前の予測の合計と実際の合計、距離) */
  predCells: number;
  realCells: number;
  predDist: number;
  realDist: number;
  /** 終わった時点の補正の値 */
  cellRatio: Record<AfKind, number>;
  distRatio: Record<SpeedLevel, number>;
  energyScale: number;
  /** 新しく判断できるようになった区画、変化が分かった区画、見えるはずの所に無かった食べ物、見つけた食べ物、食べた数 */
  determined: number;
  structureChanges: number;
  foodGone: number;
  foodsFound: number;
  ate: number;
  /** 終わった時点の変わりやすさの推定 (1/秒) と、食べ物を見つける見込み・食べ物 1 個のエネルギーの見込み */
  volatility: { structure: number; food: number };
  foodFind: number;
  foodGain: number;
  /** 選んだ行動の見込みの所要時間の平均 (種類別、秒) */
  meanT: Record<AfKind, number | null>;
  /** (dev.16) 情報の予測と発見の見込みの方式、発見の経験、見つけた食べ物に届く見込み */
  infoModel: string;
  findModel: string;
  searched: number;
  unconfirmed: number;
  reached: number;
  reachRate: number;
  /** (dev.17) 身体の感覚の方式と、進めないと感じた回数 (うち視覚で面の位置が分かった回数) */
  bodySense: string;
  /** (dev.18) 移動の予測の方式 ('body' / 'v1') */
  reachModel: string;
  held: number;
  heldSeen: number;
}

/** (dev.17) 体が進めないと感じた所 (今の状況の知覚。§15)。via: 自分が見ている面の点で説明できた / 体の感覚だけ (進む向きの体の縁) */
export interface HeldPercept {
  pos: Vec2;
  time: number;
  via: 'vision' | 'body';
  /** 感じた向き (世界座標の角度) */
  motion: number;
}

const KINDS: AfKind[] = ['move', 'back', 'turn', 'stand', 'rest'];
const TERMS: AfrTerm[] = ['cost', 'rest', 'info', 'eat', 'inst'];
const KIND_TO_OPTION: Record<AfKind, OptionId> = { move: 'explore', back: 'explore', turn: 'scan', stand: 'scan', rest: 'rest' };
const STRUCT: ReadonlySet<SpaceChannel> = new Set(['surface', 'ray', 'floor', 'passed', 'contact', 'stall']);

interface State {
  e: number;
  f: number;
  c: number;
}

interface Pending {
  record: AfrRecord;
  startPos: Vec2;
  startCells: number;
  path: number;
  last: Vec2;
}

export class AfrBrain extends AfBrain {
  /** 食べ物として知覚した物体の記憶 (存在。到達可能性は別に判断する) */
  readonly foods = new Map<string, FoodBelief>();
  /** 区画が判断できるようになったか (新しく分かったことを 1 回だけ数える) と、最後に確かめた時刻 */
  private determined!: Uint8Array;
  private confirmedAt!: Float64Array;
  /** 変わりやすさの経験: 起きた回数と、再確認までの経過時間の合計 */
  private readonly vol = { structure: { events: 0, time: 0 }, food: { events: 0, time: 0 } };
  /** 予測の補正 (予測と結果の合計) */
  private readonly calCells = Object.fromEntries(KINDS.map((k) => [k, { pred: 0, real: 0 }])) as Record<AfKind, { pred: number; real: number }>;
  private readonly calDist = { slow: { pred: 0, real: 0 }, walk: { pred: 0, real: 0 }, run: { pred: 0, real: 0 } } as Record<SpeedLevel, { pred: number; real: number }>;
  private readonly calEnergy = { pred: 0, real: 0 };
  private readonly gainsSeen: number[] = [];
  private foodsFound = 0;
  private ateCount = 0;
  /**
   * (dev.16) 発見の経験 (§14.2)。区画ごとに: 識別できる条件で見た (足元が見えた) のに食べ物が無かった / 視野の方向だが遮られて確認できなかった。
   * どちらも区画ごとに 1 回だけ数える (同じ所を見直しても、独立した探索の経験は増えない)
   */
  private searched!: Uint8Array;
  private unconfirmed!: Uint8Array;
  private searchedCount = 0;
  private unconfirmedCount = 0;
  /** 見つけた食べ物のうち、食べられた (届いた) 数 */
  private reachedCount = 0;
  /** (dev.24) 目指したが届かなかった食べ物 (後で食べた・無いと分かったら外す) */
  private readonly reachFailed = new Set<string>();
  private readonly foundIds = new Set<string>();
  /** (dev.17) 体が進めないと感じた所 (今の状況の知覚。体から離れると消える) と、直前の身体命令・速さ (固有感覚) */
  readonly held: HeldPercept[] = [];
  private heldCount = 0;
  private heldSeenCount = 0;
  private lastMotor: { direction: number; speed: number; gait: 'walk' | 'run' } | null = null;
  private lastSpeed: number | null = null;
  private determinedCount = 0;
  private structureChanges = 0;
  private foodGone = 0;
  /** この区間で新しく分かった量 (好奇心の充足に使う) */
  private learnedPending = 0;
  private dirty = new Set<number>();
  /** 面があると記憶している区画を、最後に面が見えた後で視線が通り抜けた向きと時刻 */
  private readonly passThrough = new Map<number, { angle: number; time: number }>();
  private direct = new Set<number>();
  private lastEnergy: number | null = null;
  private prevPos: Vec2 | null = null;
  private ateFlag = false;
  private eventFlag: string | null = null;
  private pending: Pending | null = null;
  private failDetail: string | null = null;
  /** 直近の行動の記録 (表示用) と、候補の afr の評価 */
  readonly records: AfrRecord[] = [];
  lastDetail = new Map<string, AfrDetail>();
  private readonly sel = {
    selections: Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<AfKind, number>,
    reasons: { cost: 0, rest: 0, info: 0, eat: 0, inst: 0, none: 0 } as Record<AfrTerm | 'none', number>,
    stops: { noReason: 0, noProspect: 0, outweighed: 0 } as Record<AfrStop, number>,
    ends: Object.fromEntries(AFR_ENDS.map((k) => [k, 0])) as Record<AfrEnd, number>,
    predCells: 0,
    realCells: 0,
    predDist: 0,
    realDist: 0,
    sumT: Object.fromEntries(KINDS.map((k) => [k, 0])) as Record<AfKind, number>,
  };

  constructor(profile: SpeciesProfile, learner: QLearner, world: { width: number; depth: number }, energy01: number) {
    super(profile, learner, world, energy01);
    this.determined = new Uint8Array(this.space.size);
    this.confirmedAt = new Float64Array(this.space.size).fill(-Infinity);
    this.searched = new Uint8Array(this.space.size);
    this.unconfirmed = new Uint8Array(this.space.size);
    this.space.listener = (ch, i) => this.onEvidence(ch, i);
    // (dev.21) 頭の注意は、afr 自身の情報の予測と同じ記憶・同じ見込みから、どこを見るかを決める
    if (AFR.gazeModel !== 'v1' && this.attention) this.attention.fieldSource = (x) => this.gazeField(x);
  }

  /** (dev.21) 直近の評価で、今の位置から (頭を振って) 識別できると見込んだ区画と、再確認の見込み (評価の時刻の値) */
  private gaze: { cells: Set<number>; recheck: Map<number, number> } | null = null;

  /**
   * (dev.21) 頭の注意の不確かさ (§18.2)。足元の知覚の範囲の区画ごとに: 識別できると見込み、まだ判断できていない区画は 1、
   * 再確認の見込みのある区画はその値、それ以外は 0。止まって見るときの情報の予測と同じ区画・同じ値なので、予測した情報を実際に見に行く
   */
  private gazeField(x: { pos: Vec2; time: number }): AttentionField {
    const sb = this.space;
    const ux: number[] = [];
    const uz: number[] = [];
    const u: number[] = [];
    const g = this.gaze;
    for (const i of sb.cellsWithin(x.pos, AFR.floorRange)) {
      const c = sb.cellCenter(i);
      const dx = c.x - x.pos.x;
      const dz = c.z - x.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < sb.cellSize * 0.5) continue;
      ux.push(dx / d);
      uz.push(dz / d);
      u.push(!g ? 0 : g.cells.has(i) && !this.determined[i] ? 1 : (g.recheck.get(i) ?? 0));
    }
    return { ux, uz, u };
  }

  /** 証拠の「今もそのままである」見込みは、構造の変わりやすさの推定で決まる (内容は消さない。§2.2) */
  protected override createSpace(world: { width: number; depth: number }, radius: number): SpaceBelief {
    const tau = (ch: SpaceChannel) => (STRUCT.has(ch) ? 1 / this.volatility('structure') : 60);
    // (dev.20) 施設の大きさを使わず、自分の記憶の容量の格子を最初の知覚の位置に置く
    const sb =
      AFR.memoryModel === 'self'
        ? new SpaceBelief(AFR.memoryExtent, AFR.memoryExtent, radius, 0.5, tau, 'self')
        : new SpaceBelief(world.width, world.depth, radius, 0.5, tau);
    sb.stallAsObstacle = AFR.stallModel === 'obstacle';
    return sb;
  }

  /** 変わりやすさ (1/秒): (事前の 1 回分 + 起きた回数) / (事前の時間 + 再確認までの経過時間の合計) */
  volatility(kind: 'structure' | 'food'): number {
    const pr = AFR.volatilityPrior[kind];
    const v = this.vol?.[kind] ?? { events: 0, time: 0 };
    return (pr.events + v.events) / (pr.time + v.time);
  }

  /**
   * 区画あたりの食べ物の存在の見込み (経験 + 生まれつきの見込み 1 回分)。
   * 'searched': 識別できる条件で見た区画 (足元が見えた区画) だけを分母にする。確認できなかった区画・まだ見ていない区画は、存在しない証拠にしない。
   * 'v1': 判断できるようになった区画 (面や接触で判断した区画も含む) を分母にする (dev.15)
   */
  foodFindRate(): number {
    const searched = AFR.findModel === 'v1' ? this.determinedCount : this.searchedCount;
    return (AFR.foodFindPrior.found + this.foodsFound) / (AFR.foodFindPrior.cells + searched);
  }

  /** 見つけた食べ物に届く (食べられる) 見込み。'v1' では常に 1 (根拠のない仮定) */
  reachRate(): number {
    if (AFR.findModel === 'v1') return 1;
    // (dev.24) 'attempted': 目指した食べ物の結果 (届いた・届かなかった) だけを分母にする。目指さなかった食べ物は数えない (KI-24)
    if (AFR.reachCount === 'attempted') return (AFR.reachPrior.reached + this.reachedCount) / (AFR.reachPrior.found + this.reachedCount + this.reachFailed.size);
    return (AFR.reachPrior.reached + this.reachedCount) / (AFR.reachPrior.found + this.foodsFound);
  }

  /** n 区画を新しく識別できる条件で見たときに、少なくとも 1 個の食べ物を見つける見込み (存在の見込みから。'v1' は dev.15 の近似) */
  findChance(n: number): number {
    const l = this.foodFindRate();
    return AFR.findModel === 'v1' ? Math.min(1, l * n) : 1 - Math.exp(-l * n);
  }

  /** 区画が判断できるようになったか (観察用) */
  isDetermined(i: number): boolean {
    return this.determined[i] === 1;
  }

  /** 発見の経験 (表示・観察用) */
  /**
   * (dev.20) この個体の空間の記憶のメモリ (バイト): 空間の信念の配列と、afr が区画ごとに持つ配列 (判断できた・確かめた時刻・探した・確認できなかった)。
   * 頭の注意の空間の知識 (1m の区画) も含める。複数の個体では個体の数に比例する
   */
  memoryBytes(): { space: number; afr: number; knowledge: number; total: number } {
    const space = this.space.memoryBytes();
    const afr = this.determined.byteLength + this.confirmedAt.byteLength + this.searched.byteLength + this.unconfirmed.byteLength;
    const knowledge = this.knowledge?.memoryBytes() ?? 0;
    return { space, afr, knowledge, total: space + afr + knowledge };
  }

  findExperience(): { found: number; reached: number; failed: number; searched: number; unconfirmed: number; determined: number } {
    return { found: this.foodsFound, reached: this.reachedCount, failed: this.reachFailed.size, searched: this.searchedCount, unconfirmed: this.unconfirmedCount, determined: this.determinedCount };
  }

  /** 食べ物 1 個で得られるエネルギーの見込み (最大に対する割合) */
  foodGain(): number {
    return (AFR.foodGainPrior + this.gainsSeen.reduce((s, x) => s + x, 0)) / (1 + this.gainsSeen.length);
  }

  /** エネルギーの消費の補正 (内受容感覚: 実際の減り方 / 身体の記述から予測した減り方) */
  energyScale(): number {
    const pr = (this.profile.physiology.metabolism * AFR.calib.energySeconds) / this.profile.physiology.maxEnergy;
    return (pr + this.calEnergy.real) / (pr + this.calEnergy.pred);
  }

  cellRatio(k: AfKind): number {
    const c = this.calCells[k];
    return (AFR.calib.cells + c.real) / (AFR.calib.cells + c.pred);
  }

  distRatio(l: SpeedLevel): number {
    const c = this.calDist[l];
    return (AFR.calib.meters + c.real) / (AFR.calib.meters + c.pred);
  }

  /** 食べ物が今もそこにある見込み */
  existence(f: FoodBelief, time: number): number {
    return f.gone ? 0 : Math.exp(-this.volatility('food') * (time - f.lastSeen));
  }

  afrSummary(): AfrSummary {
    const s = this.sel;
    const meanT = Object.fromEntries(KINDS.map((k) => [k, s.selections[k] ? s.sumT[k] / s.selections[k] : null])) as Record<AfKind, number | null>;
    return {
      selections: { ...s.selections },
      reasons: { ...s.reasons },
      stops: { ...s.stops },
      ends: { ...s.ends },
      predCells: s.predCells,
      realCells: s.realCells,
      predDist: s.predDist,
      realDist: s.realDist,
      cellRatio: Object.fromEntries(KINDS.map((k) => [k, this.cellRatio(k)])) as Record<AfKind, number>,
      distRatio: { slow: this.distRatio('slow'), walk: this.distRatio('walk'), run: this.distRatio('run') },
      energyScale: this.energyScale(),
      determined: this.determinedCount,
      structureChanges: this.structureChanges,
      foodGone: this.foodGone,
      foodsFound: this.foodsFound,
      ate: this.ateCount,
      volatility: { structure: this.volatility('structure'), food: this.volatility('food') },
      foodFind: this.foodFindRate(),
      foodGain: this.foodGain(),
      meanT,
      infoModel: AFR.infoModel,
      findModel: AFR.findModel,
      searched: this.searchedCount,
      unconfirmed: this.unconfirmedCount,
      reached: this.reachedCount,
      reachRate: this.reachRate(),
      bodySense: AFR.bodySense,
      reachModel: AFR.reachModel,
      held: this.heldCount,
      heldSeen: this.heldSeenCount,
    };
  }

  /** 内部状態のずれ (設定値からのずれ 0〜1) */
  needs(s: State = { e: this.drives.energy, f: this.drives.fatigue, c: this.drives.curiosity }): { energy: number; fatigue: number; curiosity: number } {
    return { energy: clamp01(1 - s.e), fatigue: clamp01(s.f), curiosity: clamp01(s.c) };
  }

  /** 全体のずれ D */
  D(s: State): number {
    const d = this.needs(s);
    const w = AFR.w;
    return Math.pow(w.energy * d.energy ** AFR.n + w.fatigue * d.fatigue ** AFR.n + w.curiosity * d.curiosity ** AFR.n, 1 / AFR.m);
  }

  // ---------- 内部状態・食べること ----------

  /** 好奇心は「新しく分かったこと」でだけ満たされる (§4.2)。1 か所から足元が見える範囲を判断しきると満たされる量を 1 とする */
  protected override driveInputOverride(): Partial<DriveInput> {
    const x = this.learnedPending * this.perCell();
    this.learnedPending = 0;
    return { novelPlace: 0, scanning: false, informationSatisfied: x };
  }

  private perCell(): number {
    const cs = this.space.cellSize;
    return (AFR.curiosityScale * cs * cs) / (Math.PI * AFR.floorRange * AFR.floorRange);
  }

  /** 注意 (どこを見るか) には空腹と、記憶している食べ物を渡す (存在の見込みで重みを付ける) */
  override attentionInput(p: Percept) {
    const base = super.attentionInput(p);
    const cues: { pos: Vec2; weight: number }[] = [];
    for (const f of this.foods.values()) {
      const e = this.existence(f, p.time);
      if (e > 0.05) cues.push({ pos: f.pos, weight: e });
    }
    return { ...base, hunger: this.drives.hunger, foodCues: cues };
  }

  override onAte(pos: Vec2, foodId: string, time: number): void {
    super.onAte(pos, foodId, time);
    // 自分が食べたことによる消失は「変わった」には数えない
    this.foods.delete(foodId);
    this.ateCount++;
    if (this.foundIds.delete(foodId)) this.reachedCount++;
    this.reachFailed.delete(foodId);
    this.ateFlag = true;
  }

  // ---------- 知覚と記憶 ----------

  private onEvidence(ch: SpaceChannel, i: number): void {
    if (ch === 'ray') return;
    this.dirty.add(i);
    if (ch === 'floor' || ch === 'surface') this.direct.add(i);
  }

  /** 記憶と知覚を比べ (再確認)、判断できるようになった区画を数える */
  private perceive(p: Percept): void {
    const t = p.time;
    const sb = this.space;
    const eye = this.profile.senses.eyeHeight;
    // 見通せない面があると記憶している区画を、視線が通り抜けた。区画 (0.5m) の一部にだけ面がある場合 (柱の端など) と区別するため、
    // 最後に面が見えてから 1 秒以上、30° 以上違う 2 つの向きから区画の中心近くを通り抜けたときだけ「変わった」とする
    if (p.surfaces) {
      for (const r of p.surfaces.rays) {
        const a = p.heading + r.bearing;
        const end = r.distance - 2 * sb.cellSize;
        let last = -1;
        for (let d = sb.cellSize * 0.5; d < end; d += sb.cellSize * 0.5) {
          const q = { x: p.pos.x + Math.cos(a) * d, z: p.pos.z + Math.sin(a) * d };
          const i = sb.cellOf(q);
          if (i < 0 || i === last) continue;
          last = i;
          if (sb.surfaceHeight[i] < eye || sb.evidence('surface', i, t) < AFR.changeEvidence) continue;
          const c = sb.cellCenter(i);
          if (Math.abs((c.x - p.pos.x) * Math.sin(a) - (c.z - p.pos.z) * Math.cos(a)) > 0.15) continue;
          const hit = sb.lastTime('surface', i);
          const prev = this.passThrough.get(i);
          if (!prev || prev.time <= hit) {
            this.passThrough.set(i, { angle: a, time: t });
            continue;
          }
          if (t - hit < 1 || Math.abs(wrapAngle(a - prev.angle)) < Math.PI / 6) continue;
          this.passThrough.delete(i);
          sb.revise('surface', i, t, 0.2);
          this.structureChanges++;
          this.vol.structure.events++;
          this.learnedPending++;
          this.pendingLearn(1);
          this.eventFlag = '見通せないと記憶していた所が見通せた';
          for (const j of sb.cellsWithin(c, this.profile.body.radius + 0.75)) this.dirty.add(j);
        }
      }
    }
    sb.observe(p);
    // (dev.16) 発見の経験: 足元が見えた区画 (食べ物があれば見えたはずの条件) で、食べ物が見えなかった区画を「探した」とする。
    // 視野の方向でも面に遮られて足元が見えなかった区画は「確認できなかった」で、存在しない証拠にはしない (§14.2)
    if (p.floor) {
      const f = p.floor;
      const foodCells = new Set<number>();
      for (const o of p.visible) if (o.kind === 'food') for (const j of sb.cellsWithin(o.pos, sb.cellSize)) foodCells.add(j);
      for (let k = 0; k < f.cells.length; k++) {
        // (dev.20) 見た地面の位置 (区画の中心の座標) から自分の格子の区画を求める
        const i = sb.cellOf({ x: f.xs[k], z: f.zs[k] });
        if (i < 0 || this.searched[i]) continue;
        if (f.visible[k]) {
          if (foodCells.has(i)) continue;
          this.searched[i] = 1;
          this.searchedCount++;
          if (this.unconfirmed[i]) {
            this.unconfirmed[i] = 0;
            this.unconfirmedCount--;
          }
        } else if (!this.unconfirmed[i]) {
          this.unconfirmed[i] = 1;
          this.unconfirmedCount++;
        }
      }
    }
    // 判断できるようになった区画 (新しく分かったこと) と、構造の再確認の経過時間
    const cap = this.caps.walk;
    for (const i of this.direct) {
      for (const j of sb.cellsWithin(sb.cellCenter(i), cap.radius + 0.75)) this.dirty.add(j);
      if (this.determined[i] && this.confirmedAt[i] > -Infinity) this.vol.structure.time += t - this.confirmedAt[i];
      this.confirmedAt[i] = t;
    }
    for (const i of this.dirty) {
      if (this.determined[i]) continue;
      if (assessCell(sb, i, t, cap).passability !== 'unknown') {
        this.determined[i] = 1;
        if (this.confirmedAt[i] === -Infinity) this.confirmedAt[i] = t;
        this.determinedCount++;
        this.learnedPending++;
        this.pendingLearn(1);
      }
    }
    this.dirty.clear();
    this.direct.clear();

    // 食べ物の記憶: 見えたもの、見えるはずの所に無かったもの
    const seen = new Set<string>();
    for (const o of p.visible) {
      if (o.kind !== 'food') continue;
      seen.add(o.id);
      const f = this.foods.get(o.id);
      if (!f) {
        this.foods.set(o.id, { id: o.id, pos: { ...o.pos }, firstSeen: t, lastSeen: t, seen: 1, gone: false });
        this.foodsFound++;
        this.foundIds.add(o.id);
        this.eventFlag = '食べ物が見えた';
        continue;
      }
      this.vol.food.time += t - f.lastSeen;
      const k = Math.min(f.seen, 10);
      f.pos = { x: (f.pos.x * k + o.pos.x) / (k + 1), z: (f.pos.z * k + o.pos.z) / (k + 1) };
      f.seen++;
      f.lastSeen = t;
      if (f.gone) {
        f.gone = false;
        this.eventFlag = '無いと思った食べ物が見えた';
      }
    }
    for (const f of this.foods.values()) {
      if (f.gone || seen.has(f.id) || !this.shouldSee(f.pos, p)) continue;
      f.gone = true;
      this.foodGone++;
      // (dev.24) 無いと分かった食べ物は、届かなかった経験ではない (存在の経験)
      this.reachFailed.delete(f.id);
      this.vol.food.events++;
      this.vol.food.time += t - f.lastSeen;
      this.learnedPending++;
      this.pendingLearn(1);
      this.eventFlag = '見えるはずの所に食べ物が無かった';
    }
  }

  private pendingLearn(n: number): void {
    if (this.pending) this.pending.record.real = { ...(this.pending.record.real ?? { T: 0, L: 0, cells: 0, ate: false }), cells: (this.pending.record.real?.cells ?? 0) + n };
  }

  /**
   * 自分の知覚の性質から、その位置の地面が今見えているはずか (視野の端と遠くは余裕を取る)。
   * 視線の間に面の証拠が 1 つでもあれば、見えるかどうか分からないので「見えるはず」としない。
   */
  private shouldSee(q: Vec2, p: Percept): boolean {
    const s = this.profile.senses;
    const dx = q.x - p.pos.x;
    const dz = q.z - p.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > s.visionRange - 1 || d < 0.3) return false;
    const gaze = p.heading + (p.head ?? 0);
    if (Math.abs(wrapAngle(Math.atan2(dz, dx) - gaze)) > (s.fovDeg / 2 - 10) * (Math.PI / 180)) return false;
    const sb = this.space;
    for (let u = 0.25; u < d - 0.25; u += 0.25) {
      const i = sb.cellOf({ x: p.pos.x + (dx * u) / d, z: p.pos.z + (dz * u) / d });
      if (i < 0 || sb.evidence('surface', i, p.time) > 0.05) return false;
    }
    return true;
  }

  // ---------- 判断 ----------

  override decide(p: Percept, ctx: BrainContext): MotorCommand {
    this.lastPercept = p;
    this.calibrateEnergy(p);
    this.updateDrives(p);
    this.memory.observe(p, () => false);
    this.perceive(p);
    if (AFR.bodySense === 'held') this.senseBody(p);

    const cur = this.afAction;
    if (cur) this.stats.time[cur.kind] += p.dt;
    if (this.pending && this.prevPos) {
      this.pending.path += Math.hypot(p.pos.x - this.pending.last.x, p.pos.z - this.pending.last.z);
      this.pending.last = p.pos;
    }
    if (cur && (cur.kind === 'move' || cur.kind === 'back') && Math.abs(cur.speed) >= 0.3 && Math.abs(p.speed ?? 0) < 0.1 && p.time - cur.start > 0.6) this.stallFor += p.dt;
    else this.stallFor = 0;

    if (!cur) this.chooseAfr(p, ctx.rng, null, null);
    else {
      const end = this.ended(cur, p);
      if (end) this.chooseAfr(p, ctx.rng, cur, end);
      else if (this.eventFlag || p.time + 1e-9 >= this.nextEval) this.reevaluateAfr(p, ctx.rng, cur);
    }
    this.eventFlag = null;
    this.ateFlag = false;
    this.prevPos = p.pos;
    const cmd = this.motor(this.afAction!, p);
    this.lastMotor = cmd.kind === 'move' ? { direction: cmd.direction, speed: cmd.speed, gait: cmd.gait } : null;
    this.lastSpeed = p.speed ?? 0;
    return cmd;
  }

  /**
   * (dev.17) 身体の感覚 (§15)。直前の身体命令 (進む向きと速さ) と、固有感覚の速さを比べる。
   * 体が命令の向きを向いているのに、自分の身体の加速の能力で出せるはずの速さが出なければ、体はその向きへ進めない (反射に抑えられた) と感じる。
   * 感じた速さから、止まれる距離 (自分の減速の能力) の先に何かがあると分かる。その位置は、今見えている面の点のうち、進む体の幅に入り
   * それを説明できる最も近い点 (視覚)。見えていなければ、進む向きの体の縁のすぐ先 (体の感覚だけ)。
   * これは失敗の記録ではなく今の状況の知覚で、体がそこから離れると消える。真の世界は使わない。
   */
  private senseBody(p: Percept): void {
    const r = this.profile.body.radius;
    // 体から離れた知覚は、今の状況の知覚ではなくなる
    for (let k = this.held.length - 1; k >= 0; k--) {
      const h = this.held[k];
      if (Math.hypot(h.pos.x - p.pos.x, h.pos.z - p.pos.z) > r + AFR.heldRange) this.held.splice(k, 1);
    }
    const m = this.lastMotor;
    if (!m || m.speed === 0 || this.lastSpeed === null) return;
    // 体が命令の向きを向いていなければ、速さが出ないのは向きを変えている途中だから (固有感覚の頭・体の向き)
    if (Math.abs(wrapAngle(m.direction - p.heading)) > 0.05) return;
    const b = this.profile.body;
    const want = m.speed > 0 ? Math.min(m.speed, m.gait === 'run' ? b.runSpeed : b.walkSpeed) : Math.min(-m.speed, b.backSpeed);
    const v0 = Math.abs(this.lastSpeed);
    const v = Math.abs(p.speed ?? 0);
    const step = b.accel * p.dt;
    const expected = Math.min(want, v0 + step);
    if (v >= expected - 0.5 * step) return;
    const motion = m.speed > 0 ? p.heading : wrapAngle(p.heading + Math.PI);
    // 感じた速さで止まれる距離 = 体の縁から何かまでの距離の目安
    const f = v * p.dt + stopDistance(v, b.accel);
    const ux = Math.cos(motion);
    const uz = Math.sin(motion);
    let best: Vec2 | null = null;
    let bestFree = Infinity;
    const sc = p.surfaces;
    if (sc)
      for (const ray of sc.rays) {
        if (ray.height === null || ray.height <= b.stepHeight) continue;
        const a = p.heading + ray.bearing;
        const qx = p.pos.x + Math.cos(a) * ray.distance;
        const qz = p.pos.z + Math.sin(a) * ray.distance;
        const along = (qx - p.pos.x) * ux + (qz - p.pos.z) * uz;
        const lat = (qx - p.pos.x) * uz - (qz - p.pos.z) * ux;
        if (along <= 0 || Math.abs(lat) >= r) continue;
        const free = along - Math.sqrt(r * r - lat * lat);
        if (free < bestFree) {
          bestFree = free;
          best = { x: qx, z: qz };
        }
      }
    const seen = best !== null && bestFree <= f + 0.1;
    const pos = seen ? best! : { x: p.pos.x + ux * (r + f), z: p.pos.z + uz * (r + f) };
    // 体の近く (今の状況) でなければ、ここでは扱わない (速いうちに抑えられた分は、近づいてから改めて感じる)
    if (Math.hypot(pos.x - p.pos.x, pos.z - p.pos.z) > r + AFR.heldRange) return;
    // 同じ所 (5cm 以内) の知覚は置き換える
    const same = this.held.findIndex((h) => Math.hypot(h.pos.x - pos.x, h.pos.z - pos.z) < 0.05);
    const percept: HeldPercept = { pos, time: p.time, via: seen ? 'vision' : 'body', motion };
    if (same >= 0) this.held[same] = percept;
    else {
      this.held.push(percept);
      this.heldCount++;
      if (seen) this.heldSeenCount++;
    }
  }

  /**
   * (dev.17) 進めないと感じた所の知覚と自分の体の大きさから、この位置からこの向きへ体の縁が触れずに進める距離 (感じた所が無ければ Infinity)。
   * 身体の反射と同じ幾何 (進む体の幅に入る点までの距離 − 体の半径の分)
   */
  heldFree(from: Vec2, motion: number): number {
    if (AFR.bodySense !== 'held' || this.held.length === 0) return Infinity;
    const r = this.profile.body.radius;
    const ux = Math.cos(motion);
    const uz = Math.sin(motion);
    let free = Infinity;
    for (const h of this.held) {
      const along = (h.pos.x - from.x) * ux + (h.pos.z - from.z) * uz;
      const lat = (h.pos.x - from.x) * uz - (h.pos.z - from.z) * ux;
      if (along <= 0 || Math.abs(lat) >= r) continue;
      free = Math.min(free, Math.max(0, along - Math.sqrt(r * r - lat * lat)));
    }
    return free;
  }

  /**
   * (dev.18) 進む向きの確かに進める距離。体の中心線の上の区画 (従来の調べ方) に加えて、体の幅に入る障害物で制限する (§16)。
   * 使うのは個体の知覚と記憶だけ: 今見えている面の点 (視覚) と、空間の信念で通れない証拠のある区画。真の世界は使わない。
   */
  protected override probe(
    angle: number,
    from: Vec2,
    time: number,
    mode: 'walk' | 'run',
    cache?: Map<number, CellAssessment>,
  ): { knownFree: number; blockedAt: number; near: number[] } {
    const pr = AFR.reachModel === 'located' ? this.locatedProbe(angle, from, time, mode, cache) : super.probe(angle, from, time, mode, cache);
    if (AFR.reachModel === 'v1') return pr;
    const w = this.bodyFree(angle, from, time, pr.knownFree);
    if (w >= pr.knownFree) return pr;
    return { ...pr, knownFree: w, blockedAt: Math.min(pr.blockedAt, w) };
  }

  /** (dev.23) 'located' の中心線の区画の評価の記録 (af3 と共通の評価の記録とは分ける) */
  private locatedCache = new WeakMap<Map<number, CellAssessment>, Map<number, CellAssessment>>();

  /**
   * (dev.23) 中心線の調べ方 (`AfBrain.probe` と同じ手順)。ただし面の位置を知覚している区画の面の証拠は、通過不能に数えない (体の幅で別に判断する)
   */
  private locatedProbe(angle: number, from: Vec2, time: number, mode: 'walk' | 'run', cache?: Map<number, CellAssessment>): { knownFree: number; blockedAt: number; near: number[] } {
    const sb = this.space;
    const cap = this.caps[mode];
    let own = cache ? this.locatedCache.get(cache) : undefined;
    if (cache && !own) {
      own = new Map();
      this.locatedCache.set(cache, own);
    }
    const located = (j: number) => sb.obstacleRange(j) !== null;
    const dx = Math.cos(angle);
    const dz = Math.sin(angle);
    let knownFree = -1;
    let blockedAt = Infinity;
    const near: number[] = [];
    const self = sb.cellOf(from);
    for (let d = AF.probeStep; d <= AF.probeMax + 1e-9; d += AF.probeStep) {
      const i = sb.cellOf({ x: from.x + dx * d, z: from.z + dz * d });
      if (i < 0) {
        if (knownFree < 0) knownFree = d - AF.probeStep;
        near.push(0);
        continue;
      }
      if (i === self) {
        near.push(0);
        continue;
      }
      let a = own?.get(i);
      if (!a) {
        a = assessCell(sb, i, time, cap, located);
        own?.set(i, a);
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

  /** (dev.18) 今の知覚の面の点と、今見えている区画 (光線が通った・当たった区画)。同じ時刻・位置の調べ方で共有する */
  private bodyView: { time: number; pos: Vec2; points: Vec2[]; covered: Set<number>; obstacle: Map<number, boolean> } | null = null;

  private bodyViewAt(time: number, from: Vec2): { points: Vec2[]; covered: Set<number>; obstacle: Map<number, boolean> } {
    const bv = this.bodyView;
    if (bv && bv.time === time && bv.pos.x === from.x && bv.pos.z === from.z) return bv;
    const sb = this.space;
    const points: Vec2[] = [];
    const covered = new Set<number>();
    const p = this.lastPercept;
    // 今の知覚は、今いる所から見たものなので、同じ位置からの予測にだけ使う
    if (p?.surfaces && Math.hypot(p.pos.x - from.x, p.pos.z - from.z) < 1e-9) {
      const step = this.profile.body.stepHeight;
      const lim = AFR_PROBE_RANGE;
      for (const ray of p.surfaces.rays) {
        const a = p.heading + ray.bearing;
        const ux = Math.cos(a);
        const uz = Math.sin(a);
        const end = Math.min(ray.distance, lim);
        for (let d = sb.cellSize * 0.5; d < end; d += sb.cellSize * 0.5) {
          const i = sb.cellOf({ x: from.x + ux * d, z: from.z + uz * d });
          if (i >= 0) covered.add(i);
        }
        if (ray.height === null || ray.height <= step || ray.distance > lim) continue;
        const q = { x: from.x + ux * ray.distance, z: from.z + uz * ray.distance };
        points.push(q);
        // 当たった所の区画は、面の位置が今の知覚で分かっている
        for (const e of [-0.05, 0.05]) {
          const i = sb.cellOf({ x: q.x + ux * e, z: q.z + uz * e });
          if (i >= 0) covered.add(i);
        }
      }
    }
    const out = { time, pos: { ...from }, points, covered, obstacle: new Map<number, boolean>() };
    this.bodyView = out;
    return out;
  }

  /** (dev.18) 区画に、体が通れない証拠があるか (assessCell の通過不能の根拠と同じ重み) */
  private obstacleCell(j: number, time: number, memo: Map<number, boolean>): boolean {
    let o = memo.get(j);
    if (o !== undefined) return o;
    const sb = this.space;
    const surf = sb.evidence('surface', j, time) * (sb.surfaceHeight[j] > this.profile.body.stepHeight ? 1 : 0.3);
    o =
      Math.max(
        surf * TRAVERSAL.surfaceWeight,
        sb.evidence('contact', j, time) * TRAVERSAL.contactWeight,
        // (dev.20) 進めなかった経験は、障害物の位置を表さないので使わない (stallModel 'tried')
        sb.stallAsObstacle ? sb.evidence('stall', j, time) * TRAVERSAL.stallWeight : 0,
      ) >= TRAVERSAL.blocked;
    memo.set(j, o);
    return o;
  }

  /**
   * (dev.18) この位置からこの向きへ、体の縁が障害物に触れずに進める距離 (upTo まで調べる。無ければ Infinity)。
   * - 今見えている面: 視覚の点の位置 (身体の反射と同じ幾何: 進む体の幅に入る点までの距離 − 体の半径の分)
   * - 今見えていない区画の記憶: 区画の中で知覚した障害物の点の範囲 (面の光線が当たった点・触れた体の縁の点。`SpaceBelief.obstacleRange`)。
   *   区画全体を障害物とみなすと、体より広い隙間でも区画の大きさ (0.5m) のために塞がって見えるので、そうしない (§16.2)。
   *   位置の分からない証拠 (進めなかった) だけの区画は、区画の中心にあると推定する
   */
  bodyFree(angle: number, from: Vec2, time: number, upTo: number): number {
    const r = this.profile.body.radius;
    const sb = this.space;
    const ux = Math.cos(angle);
    const uz = Math.sin(angle);
    let free = Infinity;
    const consider = (qx: number, qz: number) => {
      const along = (qx - from.x) * ux + (qz - from.z) * uz;
      const lat = (qx - from.x) * uz - (qz - from.z) * ux;
      if (along <= 0 || Math.abs(lat) >= r) return;
      free = Math.min(free, Math.max(0, along - Math.sqrt(r * r - lat * lat)));
    };
    const bv = this.bodyViewAt(time, from);
    for (const q of bv.points) consider(q.x, q.z);
    const seen = new Set<number>();
    const half = sb.cellSize * 0.5;
    for (let d = 0; d <= Math.min(upTo, free) + r + 1e-9; d += half) {
      for (const j of sb.cellsWithin({ x: from.x + ux * d, z: from.z + uz * d }, r + half)) {
        if (seen.has(j)) continue;
        seen.add(j);
        if (bv.covered.has(j) || !this.obstacleCell(j, time, bv.obstacle)) continue;
        const box = sb.obstacleRange(j);
        if (!box) {
          // 位置の分からない証拠 (進めなかった) だけの区画は、区画の中心にあると推定する
          const c = sb.cellCenter(j);
          consider(c.x, c.z);
          continue;
        }
        // 知覚した点の範囲 (長方形) の周を 0.1m ごとに調べる (範囲の中に体の幅に入る点があれば、周にもある)
        const nx = Math.max(1, Math.ceil((box.maxX - box.minX) / 0.1));
        const nz = Math.max(1, Math.ceil((box.maxZ - box.minZ) / 0.1));
        for (let k = 0; k <= nx; k++) {
          const x = box.minX + ((box.maxX - box.minX) * k) / nx;
          consider(x, box.minZ);
          consider(x, box.maxZ);
        }
        for (let k = 1; k < nz; k++) {
          const z = box.minZ + ((box.maxZ - box.minZ) * k) / nz;
          consider(box.minX, z);
          consider(box.maxX, z);
        }
      }
    }
    return free;
  }

  /** 内受容感覚で、エネルギーの実際の減り方を身体の記述からの予測と比べる (食べたステップは除く) */
  private calibrateEnergy(p: Percept): void {
    const ph = this.profile.physiology;
    if (this.lastEnergy !== null && this.prevPos) {
      const moved = Math.hypot(p.pos.x - this.prevPos.x, p.pos.z - this.prevPos.z);
      const resting = this.current?.id === 'rest';
      const pred = (ph.metabolism * p.dt * (resting ? 0.5 : 1) + ph.moveCost * moved * (this.lastGait === 'run' ? 1.6 : 1)) / ph.maxEnergy;
      const real = this.lastEnergy - p.energy01;
      if (this.ateFlag || real < -1e-9) {
        // 食べた: 増えた量 + そのステップの消費の見込み = 食べ物 1 個で得たエネルギー
        if (this.ateFlag) this.gainsSeen.push(Math.max(0, -real + pred * this.energyScale()));
      } else if (p.energy01 > 0) {
        this.calEnergy.pred += pred;
        this.calEnergy.real += real;
      }
    }
    this.lastEnergy = p.energy01;
  }

  /** 今の行動が終わったか (知覚の条件だけ。§3) */
  private ended(cur: AfAction, p: Percept): AfrEnd | null {
    if (this.ateFlag) return 'ate';
    const fail = this.infeasible(cur, p);
    if (fail === 'finished') return 'completed';
    if (fail) {
      this.failDetail = fail;
      return 'infeasible';
    }
    const pd = this.pending;
    if (!pd) return null;
    const el = p.time - cur.start;
    if (cur.kind === 'move' || cur.kind === 'back') {
      const motion = cur.kind === 'back' ? wrapAngle(p.heading + Math.PI) : cur.direction;
      // (dev.17) 体が進めないと感じている向きなら、この運動は身体的に成り立たない (知覚による。時間や回数ではない)
      if (this.heldFree(p.pos, motion) - stopDistance(Math.abs(cur.speed), this.profile.body.accel) < AFR.minMove) {
        this.failDetail = '体が進めないと感じた';
        return 'infeasible';
      }
      const pr = this.probe(motion, p.pos, p.time, cur.speedLevel === 'run' ? 'run' : 'walk');
      if (pr.knownFree - stopDistance(Math.abs(cur.speed), this.profile.body.accel) < AFR.minMove) return 'edge';
      if (pd.path >= pd.record.pred.L - 1e-6) return 'completed';
      return null;
    }
    if ((cur.kind === 'stand' || cur.kind === 'rest') && el >= pd.record.pred.T) return 'completed';
    return null;
  }

  private reevaluateAfr(p: Percept, rng: Rng, cur: AfAction): void {
    const event = this.eventFlag;
    this.nextEval = p.time + AFR.evaluateEvery;
    const cands = this.evaluateAfr(p);
    let me = cands.find((c) => c.key === cur.key);
    if (!me) return;
    // 同じ速さの隣の向きが良ければ、向きを調整する (行動の変更ではない)
    if (cur.kind === 'move') {
      const k = Number(cur.key.slice(1, -1));
      const n = 16;
      const lv = cur.key.slice(-1);
      for (const kk of [(k + 1) % n, (k + n - 1) % n]) {
        const nb = cands.find((c) => c.key === `m${kk}${lv}`);
        if (nb && nb.value > me.value && (AFR.bodySense === 'v1' || nb.feasibility > 0)) me = nb;
      }
      if (me.key !== cur.key) {
        cur.key = me.key;
        cur.direction = me.direction;
        this.stats.adjustments++;
      }
    }
    const feasible = cands.filter((c) => c.feasibility > 0);
    const { scale } = range(feasible);
    const best = feasible.reduce((a, c) => (c.value > a.value ? c : a));
    if (best.key !== me.key && best.value > me.value + AFR.switchMargin * scale) this.selectAfr(p, rng, cur, event ? 'event' : 'better', cands);
  }

  private chooseAfr(p: Percept, rng: Rng, cur: AfAction | null, end: AfrEnd | null): void {
    this.nextEval = p.time + AFR.evaluateEvery;
    const cands = this.evaluateAfr(p);
    this.selectAfr(p, rng, cur, end, cands);
  }

  private selectAfr(p: Percept, rng: Rng, cur: AfAction | null, end: AfrEnd | null, cands: AfCandidate[]): void {
    // 終わった行動の結果を記録し、予測を補正する
    if (cur && this.pending) this.closeRecord(p, end ?? 'better');
    // 変えるとき (他の候補が上回った) は今の行動以外から、終わったときはすべてから選ぶ (選び直した結果が同じ種類でもよい)
    // 確かに通れる範囲が足りない移動 (実現可能性 0) は、候補として評価・表示するが、成り立つ運動ではないので選ばない (§11.3)
    const feasible = cands.filter((c) => c.feasibility > 0);
    const pool = end === 'better' || end === 'event' ? feasible.filter((c) => !cur || c.key !== cur.key) : feasible;
    const { max, scale } = range(pool);
    let sum = 0;
    for (const c of pool) sum += c.prob = Math.exp((c.value - max) / (AFR.temperature * scale));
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
    const reason: AfChangeReason = !cur ? 'start' : end === 'better' || end === 'event' ? 'better' : end === 'infeasible' ? 'infeasible' : 'finished';
    this.stats.changes[reason]++;
    this.lastChange = reason;
    this.lastCandidates = [...cands].sort((a, b) => b.value - a.value);
    this.lastAf = {
      time: p.time,
      reason,
      from: cur ? cur.key : null,
      chosen,
      candidates: this.lastCandidates,
      detail: end ? AFR_END_LABELS[end] + (end === 'infeasible' && this.failDetail ? ` (${this.failDetail})` : '') : undefined,
    };
    this.optionCounts[KIND_TO_OPTION[chosen.kind]]++;
    const det = this.lastDetail.get(chosen.key)!;
    const record: AfrRecord = {
      kind: chosen.kind,
      key: chosen.key,
      start: p.time,
      reason: mainReason(det),
      stop: chosen.kind === 'stand' || chosen.kind === 'rest' ? this.stopReason(cands) : null,
      pred: { T: det.T, L: det.L, cells: det.cells, recheck: det.recheck, eatP: det.eat?.p ?? 0 },
      ...(det.eat ? { target: { id: det.eat.id, via: det.eat.via } } : {}),
    };
    this.sel.selections[chosen.kind]++;
    this.sel.reasons[record.reason]++;
    this.sel.sumT[chosen.kind] += det.T;
    if (record.stop) this.sel.stops[record.stop]++;
    this.records.push(record);
    if (this.records.length > 40) this.records.shift();
    this.pending = { record, startPos: p.pos, startCells: 0, path: 0, last: p.pos };
    this.current = {
      id: KIND_TO_OPTION[chosen.kind],
      start: p.time,
      target: null,
      targetId: null,
      scanDir: 1,
      motive: record.reason === 'rest' ? 'fatigue' : record.reason === 'eat' || record.reason === 'inst' ? 'hunger' : record.reason === 'info' ? 'curiosity' : 'base',
      kind: chosen.kind,
      key: chosen.key,
      direction: chosen.direction,
      speedLevel: chosen.speedLevel,
      speed: chosen.speed,
      turnTo: chosen.kind === 'turn' ? chosen.direction : null,
    } as AfAction;
    this.stallFor = 0;
  }

  /** 止まる・休むを選んだ理由の区分 (選んだ時点の判断。§4.3)。観察用で、判断には使わない */
  private stopReason(cands: AfCandidate[]): AfrStop {
    let gross = 0;
    for (const c of cands) {
      if (c.kind !== 'move' && c.kind !== 'back') continue;
      const d = this.lastDetail.get(c.key);
      if (d) gross = Math.max(gross, d.gains.info + d.gains.eat + d.gains.inst);
    }
    if (gross > 1e-9) return 'outweighed';
    const n = this.needs();
    return n.curiosity >= AFR.needObserve || n.energy >= AFR.needObserve ? 'noProspect' : 'noReason';
  }

  /** 行動の結果を記録し、予測 (分かる量・進める距離) を補正する。補正するのは予測だけで、行動の価値は学習しない */
  private closeRecord(p: Percept, end: AfrEnd): void {
    const pd = this.pending!;
    const r = pd.record;
    const T = p.time - r.start;
    const cells = r.real?.cells ?? 0;
    r.end = end;
    r.real = { T, L: pd.path, cells, ate: end === 'ate' };
    // (dev.24、KI-24) 目指した食べ物に届かなかった経験: 身体的に進めなくなった (infeasible・edge)、または道筋の上で届く見込みの行動を
    // 最後まで続けたのに食べられなかった。他の候補が上回って変えた (better・event)・1 つ先の行動の途中は、届かなかったとはしない
    if (AFR.reachCount === 'attempted' && r.target && end !== 'ate') {
      const f = this.foods.get(r.target.id);
      if (f && !f.gone && (end === 'infeasible' || end === 'edge' || (end === 'completed' && r.target.via === 'path'))) this.reachFailed.add(r.target.id);
    }
    // 途中で変えた行動は、見込みの時間のうち経過した割合だけ予測を数える
    const frac = r.pred.T > 0 ? Math.min(1, T / r.pred.T) : 1;
    const predCells = (r.pred.cells + r.pred.recheck) * frac;
    this.calCells[r.kind].pred += predCells;
    this.calCells[r.kind].real += cells;
    this.sel.predCells += predCells;
    this.sel.realCells += cells;
    if (r.kind === 'move') {
      const lv = r.key.slice(-1) === 'r' ? 'run' : r.key.slice(-1) === 's' ? 'slow' : 'walk';
      const pl = r.pred.L * frac;
      this.calDist[lv].pred += pl;
      this.calDist[lv].real += pd.path;
      this.sel.predDist += pl;
      this.sel.realDist += pd.path;
    }
    this.sel.ends[end]++;
    this.pending = null;
  }

  /** すべての候補を評価する (候補は身体的な可能性だけで作る) */
  private evaluateAfr(p: Percept): AfCandidate[] {
    const t = p.time;
    const b = this.profile.body;
    const s = this.profile.senses;
    const ph = this.profile.physiology;
    const dr = this.profile.drives;
    const sb = this.space;
    const kE = this.energyScale();
    const G = this.foodGain();
    const now: State = { e: this.drives.energy, f: this.drives.fatigue, c: this.drives.curiosity };
    const cache = new Map<number, CellAssessment>();
    const A = (i: number) => {
      let a = cache.get(i);
      if (!a) cache.set(i, (a = assessCell(sb, i, t, this.caps.walk)));
      return a;
    };
    const vS = this.volatility('structure');
    const own = sb.cellOf(p.pos);
    // 頭を振って見回したときに見える範囲 (の半分) と、頭を動かさずに見える範囲 (視野角の半分)
    const sweepHalf = Math.min(Math.PI, b.headRange + (s.fovDeg * Math.PI) / 360);
    const fovHalf = (s.fovDeg * Math.PI) / 360;
    type View = { cells: Set<number>; recheck: Map<number, number>; clear: Set<number>; frontier: Set<number>; shadow: Set<number> };
    const views = new Map<string, View>();
    const E = s.eyeHeight;
    const TG = AFR.groundSightHeight;
    /**
     * その位置・向きから見て、判断できるようになると見込む区画と、変わっていたと分かる見込み。
     * 'sightline' (§14.1): 識別には足元が見えることが要る。目の高さ E から地面近く (TG) の点への視線が、記憶している面 (高さ h) を越えるかを、
     *   区画ごとに「これまでの面の傾き (h − E) / 距離 の最大」と比べて決める。中身の分からない区画 (面も、見通せた証拠も無い) は、
     *   そこまで視線が通ればその区画自体は見える (床か面かが分かる) が、その先は根拠が無いので数えない。
     * 'v1' (dev.15): 面の高さによる死角を考えない。
     */
    const contentSeen = (i: number) =>
      sb.evidence('floor', i, t) > 0.05 || sb.evidence('surface', i, t) > 0.05 || sb.evidence('contact', i, t) > 0.05 || sb.evidence('passed', i, t) > 0.05;
    /** (dev.22) 隣の区画 (8 方向) に、見通しを遮らない高さの面があれば、その高さ (無ければ −1)。面はこの区画まで続いているかもしれない */
    const nearSurface = new Map<number, number>();
    const surfaceNextTo = (i: number): number => {
      let h = nearSurface.get(i);
      if (h !== undefined) return h;
      h = -1;
      const c = sb.cellCenter(i);
      for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++) {
          if (!dx && !dz) continue;
          const j = sb.cellOf({ x: c.x + dx * sb.cellSize, z: c.z + dz * sb.cellSize });
          if (j >= 0 && sb.evidence('surface', j, t) > 0.05) h = Math.max(h, Math.min(sb.surfaceHeight[j], TALL));
        }
      nearSurface.set(i, h);
      return h;
    };
    /** (dev.23) 面が続いているかもしれない、中身の分からない区画 (面の証拠も中身の証拠も無く、判断できておらず、隣に面がある) */
    const maybeContinued = (j: number) => sb.evidence('surface', j, t) <= 0.05 && !this.determined[j] && !contentSeen(j) && surfaceNextTo(j) >= 0;
    /**
     * (dev.23) 見る位置からこの区画の足元 (中心) への視線が、この区画に入る直前に通る区画が、面の証拠のある区画か、面が続いているかもしれない区画か。
     * そうなら、面がこの区画に続いて足元を遮るかもしれない。そうでなければ (反対側・横から見る)、面が続いていても、その面か足元が見える
     */
    const enteredFromSurface = (pos: Vec2, i: number, self: number): boolean => {
      const c = sb.cellCenter(i);
      const L = Math.hypot(c.x - pos.x, c.z - pos.z);
      if (L < 1e-9) return false;
      const ux = (pos.x - c.x) / L;
      const uz = (pos.z - c.z) / L;
      for (let d = 0.05; d < L; d += 0.05) {
        const e = sb.cellOf({ x: c.x + ux * d, z: c.z + uz * d });
        if (e === i) continue;
        if (e < 0) return false;
        // (dev.24、'entry') 自分のいる区画から入る視線も、その区画に面の証拠があれば遮られうる ('sightline' は自分の区画を調べない)
        if (e === self) return AFR.behindSurface === 'entry' && sb.evidence('surface', e, t) > 0.05;
        return sb.evidence('surface', e, t) > 0.05 || maybeContinued(e);
      }
      return false;
    };
    const view = (pos: Vec2, facing: number, outsideOf?: number, half = sweepHalf): View => {
      const key = `${Math.round(pos.x * 4)},${Math.round(pos.z * 4)},${Math.round(facing * 8)},${outsideOf === undefined ? '' : Math.round(outsideOf * 8)},${half === sweepHalf ? '' : Math.round(half * 16)}`;
      let v = views.get(key);
      if (v) return v;
      v = { cells: new Set(), recheck: new Map(), clear: new Set(), frontier: new Set(), shadow: new Set() };
      const n = AFR.viewRays;
      const dTheta = (2 * half) / n;
      const sight = AFR.infoModel === 'sightline';
      const self = sight ? sb.cellOf(pos) : own;
      for (let r = 0; r < n; r++) {
        const ang = facing - half + (r + 0.5) * dTheta;
        if (outsideOf !== undefined && Math.abs(wrapAngle(ang - outsideOf)) <= sweepHalf) continue;
        const ux = Math.cos(ang);
        const uz = Math.sin(ang);
        let last = -1;
        let slope = -Infinity;
        for (let d = 0.25; d <= AFR.floorRange; d += 0.25) {
          const i = sb.cellOf({ x: pos.x + ux * d, z: pos.z + uz * d });
          if (i < 0) break;
          if (i === last || i === self) continue;
          last = i;
          if (!sight) {
            const tall = sb.surfaceHeight[i] >= s.eyeHeight && sb.evidence('surface', i, t) >= 0.3;
            if (!this.determined[i] && A(i).passability === 'unknown') {
              v.cells.add(i);
              // 見通せるか分からない未知の区画の先は数えない (視線が通った証拠があれば先へ)
              if (sb.evidence('ray', i, t) < 0.05) break;
            } else if (this.confirmedAt[i] > -Infinity) {
              v.recheck.set(i, 1 - Math.exp(-vS * (t - this.confirmedAt[i])));
            }
            if (tall) break;
            continue;
          }
          const surf = sb.evidence('surface', i, t) > 0.05;
          const h = surf ? Math.min(sb.surfaceHeight[i], TALL) : 0;
          // この区画の足元 (区画の中心の地面近くの点。知覚と同じ) への視線が、手前の面を越えるか。面のある区画は、面の上端が見えるか
          const cc = sb.cellCenter(i);
          const dc = Math.hypot(cc.x - pos.x, cc.z - pos.z);
          // 足元が見えるのは、区画の中心が足元の知覚の距離 (6m) の中にあるときだけ (知覚と同じ条件)
          const seen = surf ? (h - E) / d > slope : dc <= AFR.floorRange && (TG - E) / dc > slope;
          const und = !this.determined[i] && A(i).passability === 'unknown';
          // (dev.22) 面のある区画に隣り合う、中身の証拠 (足元・面・接触・通った) の無い区画: 面がこの区画まで続いているかもしれない
          // (面の位置と奥行きは区画の中で分からず、知覚の光線は面の手前の側にしか当たらない。目の高さの視線が通った証拠は、低い面が無いことを示さない)。
          // この区画は識別できるとは予測せず (死角)、面がこの区画を出る所まで続くとみなして、その先の視線を見積もる
          let hn = AFR.behindSurface !== 'v1' && !surf && !this.determined[i] && !contentSeen(i) ? surfaceNextTo(i) : -1;
          // (dev.23) 視線が面の側から入るときだけ (KI-20)
          if (hn >= 0 && (AFR.behindSurface === 'sightline' || AFR.behindSurface === 'entry') && !enteredFromSurface(pos, i, self)) hn = -1;
          if (hn >= 0) {
            if (hn >= E) break;
            if (und && dc <= AFR.floorRange) v.shadow.add(i);
            slope = Math.max(slope, (hn - E) / exitDistance(pos, ux, uz, cc, sb.cellSize / 2));
            continue;
          }
          if (und) {
            if (seen) v.cells.add(i);
            else if (surf || dc <= AFR.floorRange) v.shadow.add(i);
          } else if (seen && this.confirmedAt[i] > -Infinity) {
            v.recheck.set(i, 1 - Math.exp(-vS * (t - this.confirmedAt[i])));
          }
          if (surf) {
            if (h >= E) break;
            // 面は区画のどこにあるか分からないので、視線が区画を出る所まで面があるとみなす (遮る側に見積もる)
            slope = Math.max(slope, (h - E) / exitDistance(pos, ux, uz, cc, sb.cellSize / 2));
            continue;
          }
          // 接触・進めなかった証拠だけがある区画は、高さが分からない遮りとして扱い、その先は数えない
          // (dev.20) 進めなかった経験は高さの分からない面の証拠ではないので、視線を遮るとしない (stallModel 'tried')
          if (sb.evidence('contact', i, t) > 0.05 || (sb.stallAsObstacle && sb.evidence('stall', i, t) > 0.05)) break;
          const known = this.determined[i] || sb.evidence('ray', i, t) >= 0.05 || sb.evidence('floor', i, t) > 0.05 || sb.evidence('passed', i, t) > 0.05;
          if (!known) {
            if (und && seen) v.frontier.add(i);
            break;
          }
          if (und && seen) v.clear.add(i);
        }
      }
      views.set(key, v);
      return v;
    };

    const foods = [...this.foods.values()].map((f) => ({ f, p: this.existence(f, t) })).filter((x) => x.p > 0.02);
    const reachTot = b.radius + AFR.eatReach;
    /** 点 a から点 c へ、信念で確かに通れる区画だけを通る直線で行けるか */
    const straightKnown = (a: Vec2, c: Vec2, upTo: number) => {
      const dx = c.x - a.x;
      const dz = c.z - a.z;
      const d = Math.hypot(dx, dz);
      const self = sb.cellOf(a);
      for (let u = 0.25; u <= Math.min(d, upTo); u += 0.25) {
        const i = sb.cellOf({ x: a.x + (dx * u) / d, z: a.z + (dz * u) / d });
        if (i < 0) return false;
        if (i === self) continue;
        const pa = A(i).passability;
        if (pa === 'blocked' || pa === 'unknown') return false;
      }
      return true;
    };

    /** 行動の見込みの内部状態から、何もしなかった場合との差 (内訳つき) を求める */
    const outcome = (o: {
      T: number;
      Tmove: number;
      dist: number;
      run: boolean;
      rest: boolean;
      learn: number;
      eatP: number;
      eatT: number;
      inst: number;
    }): { gains: Record<AfrTerm, number>; total: number } => {
      const T = Math.max(o.T, 1e-3);
      const rise = dr.curiosityRise * T;
      const base: State = { e: now.e - (kE * ph.metabolism * T) / ph.maxEnergy, f: Math.min(1, now.f + dr.fatigueAwake * T), c: Math.min(1, now.c + rise) };
      // 1. 身体の負担 (移動のエネルギーと疲労)
      const moveE = (kE * ph.moveCost * o.dist * (o.run ? 1.6 : 1)) / ph.maxEnergy;
      const s1: State = { ...base, e: base.e - moveE, f: Math.min(1, base.f + dr.fatiguePerMeter * o.dist * (o.run ? dr.fatigueRunMul : 1)) };
      // 2. 休息 (疲労の回復と、休息中の代謝の軽さ)
      const s2: State = o.rest ? { ...s1, e: s1.e + (0.5 * kE * ph.metabolism * T) / ph.maxEnergy, f: Math.max(0, now.f - dr.fatigueRecovery * T) } : s1;
      // 3. 新しく分かること (好奇心)
      const s3: State = { ...s2, c: clamp01(s2.c - o.learn * this.perCell()) };
      // 4. 食べる見込み (存在の見込みで重みを付けた期待値)
      const Db = this.D(base);
      const D1 = this.D(s1);
      const D2 = this.D(s2);
      const D3 = this.D(s3);
      const D4 = o.eatP > 0 ? o.eatP * this.D({ ...s3, e: Math.min(1, s3.e + G) }) + (1 - o.eatP) * D3 : D3;
      const gains = { cost: Db - D1, rest: D1 - D2, info: D2 - D3, eat: D3 - D4, inst: o.inst };
      const total = gains.cost + gains.rest + gains.info + gains.eat + gains.inst;
      return { gains, total };
    };
    const stakeNow = this.D(now) - this.D({ ...now, e: Math.min(1, now.e + G) });
    const lambda = this.foodFindRate();

    type Raw = {
      c: Omit<AfCandidate, 'value' | 'prob' | 'terms' | 'infoNovel' | 'infoKnown'>;
      T: number;
      dist: number;
      run: boolean;
      rest: boolean;
      cells: Set<number>;
      recheck: number;
      basis: { clear: number; frontier: number; shadow: number };
      views?: AfrDetail['views'];
      eat: AfrDetail['eat'];
      eatT: number;
      /** (dev.24) 見る位置 (止まる行動は今の位置、移動は道筋の見る位置) */
      pts?: Vec2[];
    };
    const raws: Raw[] = [];
    const viewOf = (pts: { pos: Vec2; facing: number }[], outsideOf?: number, half = sweepHalf) => {
      const cells = new Set<number>();
      const rc = new Map<number, number>();
      const clear = new Set<number>();
      const frontier = new Set<number>();
      const shadow = new Set<number>();
      for (const q of pts) {
        const v = view(q.pos, q.facing, outsideOf, half);
        for (const i of v.cells) cells.add(i);
        for (const [i, x] of v.recheck) rc.set(i, x);
        for (const i of v.clear) clear.add(i);
        for (const i of v.frontier) frontier.add(i);
        for (const i of v.shadow) shadow.add(i);
      }
      let recheck = 0;
      for (const x of rc.values()) recheck += x;
      for (const i of cells) shadow.delete(i);
      const views = AFR.keepViews ? { cells: [...cells], shadow: [...shadow], points: pts.map((q) => q.pos) } : undefined;
      return { cells, recheck, basis: { clear: clear.size, frontier: frontier.size, shadow: shadow.size }, views };
    };
    const sweep = (4 * b.headRange) / b.headTurnRate;
    const here = viewOf([{ pos: p.pos, facing: p.heading }]);
    if (AFR.gazeModel !== 'v1') {
      const hv = view(p.pos, p.heading);
      this.gaze = { cells: hv.cells, recheck: hv.recheck };
    }
    // (dev.21) 移動中は頭を振って見回す時間を所要時間に入れないので、各地点で見えるのは進む向きの視野だけ ('aligned')
    const moveHalf = AFR.gazeModel !== 'v1' ? fovHalf : sweepHalf;
    /**
     * (dev.22、'held') 止まって見る・休む・向きを変えるで実際に見える範囲。これらの行動は視線の命令を持たず、視線は注意が決める。
     * 注意の見る方向は世界座標で保たれ (切り替えは別の方向の評価が一定以上上回ったときだけ)、頭は回せる範囲の端までしか追わない。
     * 今の視線から、行動の終わりの体の向き (facing) で注意の見る方向へ頭を回した視線までの範囲を、視野ごと数える
     */
    const held = AFR.gazeModel === 'held';
    const gazeNow = p.heading + (p.head ?? 0);
    const target = this.attention?.target ?? p.heading;
    const gazeView = (facing: number) => {
      const end = facing + Math.max(-b.headRange, Math.min(b.headRange, wrapAngle(target - facing)));
      const d = wrapAngle(end - gazeNow);
      return viewOf([{ pos: p.pos, facing: wrapAngle(gazeNow + d / 2) }], undefined, Math.min(Math.PI, fovHalf + Math.abs(d) / 2));
    };
    const stillView = held ? gazeView(p.heading) : here;
    const still = { speedLevel: null, speed: 0, knownFree: 0, blockedAt: Infinity, reach: 0, feasibility: 1 };
    // 止まって見るの長さ (止まっている予定の時間) は dev.21 と同じ値。'held' では頭を振る時間ではなく、止まる長さの仮置きとして使う (§19.2)
    raws.push({ c: { key: 'stand', kind: 'stand', direction: p.heading, ...still }, T: sweep, dist: 0, run: false, rest: false, ...stillView, eat: null, eatT: 0 });
    // 休む: 知覚と注意は休息中も働く (止まって見ると同じ見込み)。終わりは疲労が回復するまで
    raws.push({
      c: { key: 'rest', kind: 'rest', direction: p.heading, ...still },
      T: Math.max(sweep, now.f / dr.fatigueRecovery),
      dist: 0,
      run: false,
      rest: true,
      ...stillView,
      eat: null,
      eatT: 0,
    });
    for (const side of [1, -1]) {
      const to = wrapAngle(p.heading + side * (Math.PI / 2));
      raws.push({
        c: { key: side > 0 ? 'turn+' : 'turn-', kind: 'turn', direction: to, ...still },
        T: Math.PI / 2 / b.turnRate + (held ? 0 : sweep),
        dist: 0,
        run: false,
        rest: false,
        ...(held ? gazeView(to) : viewOf([{ pos: p.pos, facing: to }], p.heading)),
        eat: null,
        eatT: 0,
      });
    }
    const speeds: [SpeedLevel, number][] = [
      ['slow', b.walkSpeed * 0.5],
      ['walk', b.walkSpeed],
      ['run', b.runSpeed],
    ];
    const moves: { level: SpeedLevel | null; speed: number; dir: number; motion: number; kind: AfKind; key: string }[] = [];
    for (let k = 0; k < 16; k++) {
      const dir = wrapAngle((2 * Math.PI * k) / 16);
      for (const [level, speed] of speeds) moves.push({ level, speed, dir, motion: dir, kind: 'move', key: `m${k}${level[0]}` });
    }
    moves.push({ level: null, speed: -b.backSpeed, dir: p.heading, motion: wrapAngle(p.heading + Math.PI), kind: 'back', key: 'back' });
    const probes = new Map<string, ReturnType<AfrBrain['probe']>>();
    for (const m of moves) {
      const mode = m.level === 'run' ? 'run' : 'walk';
      const pk = `${m.motion.toFixed(4)}${mode}`;
      let pr = probes.get(pk);
      if (!pr) probes.set(pk, (pr = this.probe(m.motion, p.pos, t, mode, cache)));
      const v = Math.abs(m.speed);
      // (dev.17) 確かに進める距離は、空間の信念と、体が進めないと感じている所の知覚の両方で決まる
      const Lk = Math.max(0, Math.min(pr.knownFree, this.heldFree(p.pos, m.motion)) - stopDistance(v, b.accel));
      const ok = Lk >= AFR.minMove;
      const L = ok ? Math.min(Lk, Lk * this.distRatio(m.level ?? 'slow')) : 0;
      const ux = Math.cos(m.motion);
      const uz = Math.sin(m.motion);
      const facing = m.kind === 'back' ? p.heading : m.dir;
      const pts: { pos: Vec2; facing: number }[] = [];
      if (ok) {
        for (let u = AFR.viewpointSpacing; u < L; u += AFR.viewpointSpacing) pts.push({ pos: { x: p.pos.x + ux * u, z: p.pos.z + uz * u }, facing });
        pts.push({ pos: { x: p.pos.x + ux * L, z: p.pos.z + uz * L }, facing });
      }
      const vw = ok ? viewOf(pts, undefined, moveHalf) : { cells: new Set<number>(), recheck: 0, basis: { clear: 0, frontier: 0, shadow: 0 }, views: undefined };
      const T = ok ? L / v + v / b.accel : AFR.evaluateEvery;
      // 食べる見込み: この運動の道筋で口が届く食べ物、または終えた位置から確かに通れる直線で届く食べ物 (行動の 1 つ先まで。§11.2)
      let eat: AfrDetail['eat'] = null;
      let eatT = 0;
      let dist = L;
      let total = T;
      if (ok) {
        let best = -Infinity;
        for (const { f, p: pe } of foods) {
          const rx = f.pos.x - p.pos.x;
          const rz = f.pos.z - p.pos.z;
          const along = rx * ux + rz * uz;
          const lat = Math.abs(rx * uz - rz * ux);
          if (along >= 0 && lat <= reachTot && along - Math.sqrt(reachTot * reachTot - lat * lat) <= L) {
            const se = Math.max(0, along - Math.sqrt(reachTot * reachTot - lat * lat));
            const score = pe / (se / v + 1e-3);
            if (score > best) {
              best = score;
              eat = { id: f.id, p: pe, via: 'path' };
              eatT = se / v;
              dist = se;
              total = se / v + v / b.accel;
            }
            continue;
          }
          const E = { x: p.pos.x + ux * L, z: p.pos.z + uz * L };
          const d2 = Math.hypot(f.pos.x - E.x, f.pos.z - E.z);
          const run2 = Math.max(0, d2 - reachTot);
          if (!straightKnown(E, f.pos, run2)) continue;
          const T2 = run2 / b.walkSpeed + b.walkSpeed / b.accel;
          const score = pe / (T + T2);
          if (score > best) {
            best = score;
            eat = { id: f.id, p: pe, via: 'next' };
            eatT = T + T2;
            dist = L + run2;
            total = T + T2;
          }
        }
      }
      raws.push({
        c: { key: m.key, kind: m.kind, direction: m.dir, speedLevel: m.level, speed: m.speed, knownFree: pr.knownFree, blockedAt: pr.blockedAt, reach: L, feasibility: ok ? 1 : 0 },
        T: total,
        dist,
        run: m.level === 'run',
        rest: false,
        cells: vw.cells,
        recheck: vw.recheck,
        basis: vw.basis,
        views: vw.views,
        eat,
        eatT,
        pts: pts.map((q) => q.pos),
      });
    }

    // 食べる見込みが付かない (届くか分からない) 食べ物: 届くかを確かめる情報に、食べたときの改善の大きさで価値を付ける (確率にしない。§11.4 の 4)
    const reachable = new Set(raws.filter((r) => r.eat).map((r) => r.eat!.id));
    const pendingFoods = foods.filter((x) => !reachable.has(x.f.id) && !straightKnown(p.pos, x.f.pos, Math.max(0, Math.hypot(x.f.pos.x - p.pos.x, x.f.pos.z - p.pos.z) - reachTot)));
    const relevant = pendingFoods.map(({ f, p: pe }) => {
      const U = new Set<number>();
      const dx = f.pos.x - p.pos.x;
      const dz = f.pos.z - p.pos.z;
      const d = Math.hypot(dx, dz);
      for (let u = 0; u <= d; u += 0.5) for (const i of sb.cellsWithin({ x: p.pos.x + (dx * u) / d, z: p.pos.z + (dz * u) / d }, AFR.corridor)) if (!this.determined[i]) U.add(i);
      for (const i of sb.cellsWithin(f.pos, AFR.foodSurround)) if (!this.determined[i]) U.add(i);
      return { U, stake: pe * stakeNow, pos: f.pos };
    });
    /** (dev.24、KI-25) 見つけた・届くと分かった後に、食べ物へ行く時間の見込み (1 つ先の食べる見込みと同じ形: 歩く速さで、口が届くまで) */
    const travelTo = (d: number) => Math.max(0, d - reachTot) / b.walkSpeed + b.walkSpeed / b.accel;

    const out: AfCandidate[] = [];
    this.lastDetail = new Map();
    for (const r of raws) {
      const ratio = this.cellRatio(r.c.kind);
      const expected = ratio * (r.cells.size + r.recheck);
      let inst = 0;
      let instRelPos: Vec2 | null = null;
      for (const x of relevant) {
        if (x.U.size === 0) continue;
        let hit = 0;
        for (const i of r.cells) if (x.U.has(i)) hit++;
        const v = x.stake * Math.min(1, (ratio * hit) / x.U.size);
        if (v > inst) {
          inst = v;
          instRelPos = x.pos;
        }
      }
      const instRel = inst;
      const travelOn = AFR.instTime === 'travel' && AFR.valueBasis === 'rate';
      const vpts = r.pts && r.pts.length ? r.pts : [p.pos];
      const endPos = vpts[vpts.length - 1];
      // 見たことのない所で食べ物が見つかる見込み (経験から推定。§11.4 の 1、§14.2)。
      // 動機 (食べたときの改善 stakeNow) と、見つかる見込み・届く見込みは別に求めて掛ける (空腹で見込みは上がらない)
      let find: AfrDetail['find'] = null;
      if (AFR.findModel === 'v1') {
        inst += Math.min(1, lambda * ratio * r.cells.size) * stakeNow;
      } else {
        const pFind = this.findChance(ratio * r.cells.size);
        const pReach = this.reachRate();
        inst += pFind * pReach * stakeNow;
        find = { n: ratio * r.cells.size, pFind, pReach, stake: stakeNow };
        // (dev.24、KI-25) 見つけた後に行く時間: 新しく見る区画への、その区画が見える最も近い見る位置からの距離の平均
        if (travelOn && r.cells.size > 0 && pFind > 0) {
          let sum = 0;
          for (const i of r.cells) {
            const c = sb.cellCenter(i);
            let dmin = Infinity;
            for (const q of vpts) dmin = Math.min(dmin, Math.hypot(c.x - q.x, c.z - q.z));
            sum += dmin;
          }
          find.travel = travelTo(sum / r.cells.size);
        }
      }
      const o = outcome({ T: r.T, Tmove: r.T, dist: r.dist, run: r.run, rest: r.rest, learn: expected, eatP: r.eat?.p ?? 0, eatT: r.eatT, inst });
      const Tv = Math.max(r.T, 1e-3);
      let instSplit: AfrDetail['instRel'];
      let value = AFR.valueBasis === 'rate' ? o.total / Tv : o.total;
      if (travelOn) {
        // (dev.24、KI-25) inst は食べたときの改善 (空腹の解消) の期待値なので、利益が得られるまでの時間 (行動の時間 + 食べ物へ行く時間) で割る。
        // 好奇心の情報 (見つけること・分かること自体) と他の項は、行動の時間だけで割る
        const instFind = inst - instRel;
        const relT = instRelPos ? travelTo(Math.hypot(instRelPos.x - endPos.x, instRelPos.z - endPos.z)) : 0;
        value = (o.total - inst) / Tv + instRel / (Tv + relT) + instFind / (Tv + (find?.travel ?? 0));
        instSplit = { value: instRel, travel: relT };
      }
      const detail: AfrDetail = {
        T: r.T,
        L: r.c.kind === 'move' || r.c.kind === 'back' ? r.dist : 0,
        cells: r.cells.size,
        recheck: r.recheck,
        expected,
        gains: o.gains,
        total: o.total,
        eat: r.eat,
        basis: r.basis,
        find,
        views: r.views,
        ...(instSplit ? { instRel: instSplit } : {}),
      };
      this.lastDetail.set(r.c.key, detail);
      out.push({
        ...r.c,
        infoNovel: r.cells.size,
        infoKnown: r.recheck,
        terms: { info: 0, effort: 0, rest: 0, turn: 0, risk: 0, continuity: 0 },
        value,
        prob: 0,
        afr: detail,
      });
    }
    this.stats.evaluations++;
    this.lastCandidates = [...out].sort((a, c) => c.value - a.value);
    return out;
  }
}

/** 点 pos から向き (ux, uz) の半直線が、中心 c・半幅 hw の正方形の区画を出る距離 */
function exitDistance(pos: Vec2, ux: number, uz: number, c: Vec2, hw: number): number {
  let tx = Infinity;
  let tz = Infinity;
  if (Math.abs(ux) > 1e-12) tx = ((ux > 0 ? c.x + hw : c.x - hw) - pos.x) / ux;
  if (Math.abs(uz) > 1e-12) tz = ((uz > 0 ? c.z + hw : c.z - hw) - pos.z) / uz;
  return Math.max(1e-3, Math.min(tx, tz));
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function range(c: AfCandidate[]): { max: number; scale: number } {
  let max = -Infinity;
  let min = Infinity;
  for (const x of c) {
    max = Math.max(max, x.value);
    min = Math.min(min, x.value);
  }
  return { max, scale: Math.max(max - min, 1e-12) };
}

/** 選んだ理由: D の減り方の最も大きい項 (正の項が無ければ none) */
function mainReason(d: AfrDetail): AfrTerm | 'none' {
  let best: AfrTerm | 'none' = 'none';
  let v = 1e-12;
  for (const k of TERMS) {
    if (k === 'cost') continue;
    if (d.gains[k] > v) {
      v = d.gains[k];
      best = k;
    }
  }
  return best;
}

/**
 * v0.2 (E1) の内部状態。エネルギー・空腹度・疲労度・好奇心を独立して管理する。
 * 値はすべて 0〜1。更新は知覚 (Percept) と自分の行動から計算した入力だけで行い、World は読まない。
 */

export interface DriveLevels {
  /** 身体のエネルギー残量 (生理。内受容感覚として知覚される) */
  energy: number;
  /** 空腹度: エネルギー不足で上がり、食べた直後の満腹感で一時的に下がる */
  hunger: number;
  /** 疲労度: 移動と活動で上がり、休息で下がる */
  fatigue: number;
  /** 好奇心 (情報欲求): 時間とともに上がり、新しい場所・物体・見回しで満たされる */
  curiosity: number;
}

export const DRIVE_KEYS = ['energy', 'hunger', 'fatigue', 'curiosity'] as const;

export const DRIVE_LABELS: Record<keyof DriveLevels, string> = {
  energy: 'エネルギー',
  hunger: '空腹度',
  fatigue: '疲労度',
  curiosity: '好奇心',
};

/** 内部状態の増減の速さ。種の違いはここで表す (src/species/profiles.ts) */
export interface DriveParams {
  /** このエネルギー割合を下回ると空腹を感じ始める */
  hungerOnset: number;
  /** このエネルギー割合で空腹度が最大になる */
  hungerMax: number;
  /** 1 回食べたときに増える満腹感 */
  satietyPerFood: number;
  /** 満腹感が消える時定数 (秒) */
  satietyTau: number;
  /** 移動 1m あたりの疲労 */
  fatiguePerMeter: number;
  /** 走ったときの疲労の倍率 */
  fatigueRunMul: number;
  /** 起きて活動しているだけで溜まる疲労 (毎秒) */
  fatigueAwake: number;
  /** 休息中の回復 (毎秒) */
  fatigueRecovery: number;
  /** 好奇心の上昇 (毎秒) */
  curiosityRise: number;
  /** 未知の区画に入ったときの充足 (新規性 1 のとき) */
  curiosityNovelPlace: number;
  /** 初めて見る物体 1 つあたりの充足 */
  curiosityNewObject: number;
  /** 見回し中の充足 (毎秒) */
  curiosityScan: number;
  /** 試行開始時の値 */
  initialFatigue: number;
  initialCuriosity: number;
}

/** 1 ステップ分の入力 (すべて動物自身が分かる情報) */
export interface DriveInput {
  dt: number;
  energy01: number;
  /** このステップで移動した距離 (自己運動の感覚) */
  moved: number;
  running: boolean;
  resting: boolean;
  scanning: boolean;
  /** 新しい区画に入ったときの、その区画の新規性 (0〜1)。入っていなければ 0 */
  novelPlace: number;
  /** 初めて見た物体の数 */
  newObjects: number;
  /**
   * (AF-3) 実際に得た情報による好奇心の充足 (そのまま差し引く量)。AF 系の知能だけが渡す。
   * 省略時は何もしない (既存の知能の計算は変わらない)
   */
  informationSatisfied?: number;
}

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

export class Drives implements DriveLevels {
  energy: number;
  hunger = 0;
  fatigue: number;
  curiosity: number;
  /** 満腹感 (空腹度を一時的に下げる) */
  satiety = 0;

  constructor(
    readonly params: DriveParams,
    energy01: number,
  ) {
    this.energy = energy01;
    this.fatigue = params.initialFatigue;
    this.curiosity = params.initialCuriosity;
    this.hunger = this.computeHunger();
  }

  update(i: DriveInput): void {
    const p = this.params;
    this.energy = clamp01(i.energy01);

    this.satiety *= Math.exp(-i.dt / p.satietyTau);
    this.hunger = this.computeHunger();

    if (i.resting) {
      this.fatigue -= p.fatigueRecovery * i.dt;
    } else {
      this.fatigue += p.fatigueAwake * i.dt + p.fatiguePerMeter * i.moved * (i.running ? p.fatigueRunMul : 1);
    }
    this.fatigue = clamp01(this.fatigue);

    this.curiosity +=
      p.curiosityRise * i.dt -
      p.curiosityNovelPlace * i.novelPlace -
      p.curiosityNewObject * i.newObjects -
      (i.scanning ? p.curiosityScan * i.dt : 0);
    if (i.informationSatisfied) this.curiosity -= i.informationSatisfied;
    this.curiosity = clamp01(this.curiosity);
  }

  onAte(): void {
    this.satiety = Math.min(1, this.satiety + this.params.satietyPerFood);
    this.hunger = this.computeHunger();
  }

  levels(): DriveLevels {
    return { energy: this.energy, hunger: this.hunger, fatigue: this.fatigue, curiosity: this.curiosity };
  }

  private computeHunger(): number {
    const p = this.params;
    const base = clamp01((p.hungerOnset - this.energy) / (p.hungerOnset - p.hungerMax));
    return clamp01(base - this.satiety);
  }
}

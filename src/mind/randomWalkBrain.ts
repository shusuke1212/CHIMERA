import { wrapAngle } from '../core/math';
import type { MotorCommand } from '../body/body';
import type { SpeciesProfile } from '../species/profiles';
import type { BrainContext } from './brain';
import type { DriveInput } from './drives';
import { DriveBrain, V02_OPTIONS, type ActiveOption } from './driveBrain';
import type { QLearner } from './learner';
import type { Percept } from './perception';

/**
 * (AF-3 の比較対象) ランダムウォーク。知覚・記憶・内部状態を行動の選択に使わない基準。
 * - 向きは 0.5 秒ごとに乱数でゆっくり変わり、速さは 0〜歩く速さの間で乱数で変わる。
 * - 身体命令は AF-3 と同じ move で、身体の速さの制限反射 (AF-1) と回避反射だけが壁から身体を守る。
 * - 内部状態は記録のためだけに更新する (好奇心は見回し・新しい区画では満たされない。AF-3 と同じ扱い)。
 */
export const RANDOM_WALK = {
  /** 向き・速さを変える間隔 (秒) */
  every: 0.5,
  /** 向きの変化の標準偏差 (rad) */
  turnSd: 0.6,
  /** 速さの変化の標準偏差 (歩く速さに対する割合) */
  speedSd: 0.3,
};

export class RandomWalkBrain extends DriveBrain {
  private next = 0;
  private dir: number | null = null;
  private speed01 = 0.5;

  constructor(profile: SpeciesProfile, learner: QLearner, world: { width: number; depth: number }, energy01: number) {
    super(profile, learner, world, energy01, { ...V02_OPTIONS });
  }

  protected override driveInputOverride(): Partial<DriveInput> {
    return { novelPlace: 0, scanning: false };
  }

  override decide(p: Percept, ctx: BrainContext): MotorCommand {
    this.lastPercept = p;
    this.updateDrives(p);
    this.memory.observe(p, () => false);
    if (this.dir === null) this.dir = p.heading;
    if (p.time + 1e-9 >= this.next) {
      this.next = p.time + RANDOM_WALK.every;
      this.dir = wrapAngle(this.dir + ctx.rng.gaussian(RANDOM_WALK.turnSd));
      this.speed01 = Math.max(0, Math.min(1, this.speed01 + ctx.rng.gaussian(RANDOM_WALK.speedSd)));
    }
    if (!this.current) {
      const a: ActiveOption = {
        id: 'explore',
        start: p.time,
        target: null,
        targetId: null,
        scanDir: 1,
        motive: 'base',
      };
      this.current = a;
      this.optionCounts.explore++;
    }
    this.lastGait = 'walk';
    return {
      kind: 'move',
      direction: this.dir,
      speed: this.speed01 * this.profile.body.walkSpeed,
      gait: 'walk',
    };
  }
}

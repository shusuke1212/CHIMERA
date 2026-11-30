import type { AABB, Landmark, Vec2 } from '../core/types';
import type { WorldConfig } from '../world/world';

/** 実験体の初期位置と向き。種は実験条件 (ExperimentConfig.species) で決める。 */
export interface AgentSpawn {
  pos: Vec2;
  heading: number;
}

export interface Scenario {
  id: string;
  name: string;
  /** 何を調べるための施設か */
  purpose: string;
  duration: number;
  world: WorldConfig;
  spawn: AgentSpawn;
}

const box = (cx: number, cz: number, w: number, d: number, height = 1.5): AABB => ({
  minX: cx - w / 2,
  maxX: cx + w / 2,
  minZ: cz - d / 2,
  maxZ: cz + d / 2,
  height,
});

const cornerLandmarks = (hw: number, hd: number): Landmark[] => [
  { id: 0, pos: { x: -hw + 1, z: -hd + 1 }, color: 0xe74c3c },
  { id: 1, pos: { x: hw - 1, z: -hd + 1 }, color: 0x3498db },
  { id: 2, pos: { x: hw - 1, z: hd - 1 }, color: 0xf1c40f },
  { id: 3, pos: { x: -hw + 1, z: hd - 1 }, color: 0x9b59b6 },
];

const at = (pos: Vec2, heading = 0): AgentSpawn => ({ pos, heading });

export const SCENARIOS: Scenario[] = [
  {
    id: 'open-field',
    name: 'オープンフィールド',
    purpose: '基本の施設。障害物の間に置かれたターゲットを、視覚で発見して近づけるか。ターゲットは取ると別の場所に再出現する。',
    duration: 180,
    world: {
      width: 30,
      depth: 30,
      obstacles: [box(-6, -6, 3, 3), box(7, -4, 2, 5), box(-5, 7, 5, 2), box(6, 8, 2.5, 2.5)],
      landmarks: cornerLandmarks(15, 15),
      food: { count: 6, energy: 25, respawnDelay: 8 },
    },
    spawn: at({ x: 0, z: 0 }),
  },
  {
    id: 'fixed-patches',
    name: '固定餌場',
    purpose: 'ターゲットは常に2か所の決まった区域にだけ出現する。一度見つけた場所を記憶して戻れるか。',
    duration: 180,
    world: {
      width: 30,
      depth: 30,
      obstacles: [box(0, -5, 8, 1), box(0, 5, 8, 1), box(-9, 0, 1, 6), box(9, 0, 1, 6)],
      landmarks: cornerLandmarks(15, 15),
      food: {
        count: 4,
        energy: 25,
        respawnDelay: 6,
        patches: [
          { center: { x: -11, z: -11 }, radius: 2.5 },
          { center: { x: 11, z: 11 }, radius: 2.5 },
        ],
      },
    },
    spawn: at({ x: 0, z: 0 }),
  },
  {
    id: 'occluded-rooms',
    name: '遮蔽された部屋',
    purpose: '壁で区切られた3部屋。壁の向こうのターゲットは見えない。遮蔽と探索の観察用。',
    duration: 180,
    world: {
      width: 36,
      depth: 24,
      obstacles: [
        // 縦の仕切り壁 (中央に出入口)
        box(-6, -7, 0.6, 10, 2.5),
        box(-6, 7, 0.6, 10, 2.5),
        box(6, -7, 0.6, 10, 2.5),
        box(6, 7, 0.6, 10, 2.5),
        box(-13, 0, 4, 1.2),
        box(13, 0, 4, 1.2),
      ],
      landmarks: cornerLandmarks(18, 12),
      food: { count: 5, energy: 25, respawnDelay: 10 },
    },
    spawn: at({ x: 0, z: 0 }, Math.PI / 2),
  },
  {
    id: 'sight-detour',
    name: '見通しと回り込み',
    purpose:
      '(B0) 見えることと行けることが一致しない施設。低い壁は両種とも越えて見える (遠いと壁の後ろに死角) が通れない。中くらいの壁はサル型だけが近づくと越えて見える。高い柱・狭い隙間・行き止まり。ターゲットは壁の向こう・柱の陰・隙間の先・行き止まりの奥に出る。',
    duration: 180,
    world: {
      width: 30,
      depth: 30,
      obstacles: [
        // 低い壁 0.25m (両種とも越えて見えるが通れない。遠いと壁の後ろに死角ができる)
        box(0, -3, 10, 0.4, 0.25),
        // 中くらいの壁 0.5m (サル型 (目 0.8m) は壁に近づくと向こうが見える。ネコ型 (目 0.45m) は見えない)
        box(-8, 6, 0.4, 8, 0.5),
        // 高い柱 (視線も通行も遮る)
        box(7, 5, 2, 2, 2),
        box(10.5, 9, 1.5, 1.5, 2),
        // 狭い隙間 (幅 1m) のある高い壁
        box(-1, 12, 10, 0.4, 1.5),
        box(9, 12, 8, 0.4, 1.5),
        // 行き止まり (+x 側だけが開いた高い壁の囲い)
        box(-12.8, -6, 0.4, 6.4, 1.5),
        box(-10.6, -9, 4.4, 0.4, 1.5),
        box(-10.6, -3, 4.4, 0.4, 1.5),
      ],
      landmarks: cornerLandmarks(15, 15),
      food: {
        count: 5,
        energy: 25,
        respawnDelay: 10,
        patches: [
          { center: { x: 0, z: 0.2 }, radius: 1.5 }, // 低い壁の向こう
          { center: { x: -10.5, z: 6 }, radius: 1.2 }, // 中くらいの壁の向こう
          { center: { x: 8.5, z: 7.6 }, radius: 0.8 }, // 柱の陰
          { center: { x: 4.5, z: 13.8 }, radius: 0.8 }, // 隙間の先
          { center: { x: -11.4, z: -6 }, radius: 0.8 }, // 行き止まりの奥
        ],
      },
    },
    spawn: at({ x: 0, z: -10 }, Math.PI / 2),
  },
];

export function getScenario(id: string): Scenario {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown scenario: ${id} (available: ${SCENARIOS.map((x) => x.id).join(', ')})`);
  return s;
}

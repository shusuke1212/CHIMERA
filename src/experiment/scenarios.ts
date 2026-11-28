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
];

export function getScenario(id: string): Scenario {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`unknown scenario: ${id} (available: ${SCENARIOS.map((x) => x.id).join(', ')})`);
  return s;
}

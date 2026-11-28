/** 水平面 (x, z) 上の2次元ベクトル。y は高さで、v0.1 のシミュレーションでは使わない。 */
export interface Vec2 {
  x: number;
  z: number;
}

export type Species = 'monkey' | 'cat';

/** 軸平行の障害物。視線と移動の両方を遮る。 */
export interface AABB {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  height: number;
}

export interface FoodItem {
  id: number;
  pos: Vec2;
  energy: number;
  active: boolean;
  respawnAt: number;
}

/** 視覚的な目印。衝突はしない。空間学習の手がかりとして使う。 */
export interface Landmark {
  id: number;
  pos: Vec2;
  color: number;
}

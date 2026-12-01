import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { getScenario, SCENARIOS } from '../src/experiment/scenarios';
import { inView } from '../src/mind/perception';
import { buildVisionFan, fanContains } from '../src/render/visionFan';
import { PROFILES } from '../src/species/profiles';
import { World } from '../src/world/world';

const SPECIES = ['monkey', 'cat'] as const;
const free = (w: World, p: { x: number; z: number }) =>
  w.inBounds(p, 0.3) && !w.obstacles.some((b) => p.x > b.minX - 0.3 && p.x < b.maxX + 0.3 && p.z > b.minZ - 0.3 && p.z < b.maxZ + 0.3);

describe('B0: vision fan drawing (display only)', () => {
  it('visibleIntervals agrees with the perception test along the ray, including gaps behind low walls', () => {
    const rng = new Rng(5);
    let gaps = 0;
    for (const sc of SCENARIOS) {
      const w = new World(sc.world, new Rng(1));
      for (let k = 0; k < 150; k++) {
        const o = { x: rng.range(-w.halfW, w.halfW), z: rng.range(-w.halfD, w.halfD) };
        if (!free(w, o)) continue;
        const a = rng.range(-Math.PI, Math.PI);
        for (const sp of SPECIES) {
          const { visionRange: R, eyeHeight: eye } = PROFILES[sp].senses;
          const iv = w.visibleIntervals(o, a, R, eye);
          if (iv.length > 1) gaps++;
          for (let d = 0.013; d < R; d += 0.05) {
            const p = { x: o.x + Math.cos(a) * d, z: o.z + Math.sin(a) * d };
            const truth = w.inBounds(p) && w.visibleFrom(o, eye, p);
            const nearEdge = iv.some(([s, e]) => Math.abs(d - s) < 1e-6 || Math.abs(d - e) < 1e-6);
            if (!nearEdge) expect(iv.some(([s, e]) => d >= s && d <= e)).toBe(truth);
          }
        }
      }
    }
    expect(gaps).toBeGreaterThan(0);
  });

  it('the shadow right behind the low wall is not painted (the thin spike seen on the cat)', () => {
    const w = new World(getScenario('sight-detour').world, new Rng(1));
    const s = PROFILES.cat.senses;
    const fov = (s.fovDeg * Math.PI) / 180;
    for (const z of [-10, -9.8, -9]) {
      const o = { x: 0, z };
      const fan = buildVisionFan(w, o, Math.PI / 2, fov, s.visionRange, s.eyeHeight);
      const self = { pos: o, heading: Math.PI / 2 } as never;
      // 壁の真後ろ (z -2.8 〜 -1.6) は見えない。扇形にも入らない
      for (let x = -3; x <= 3; x += 0.25)
        for (let zz = -2.7; zz <= -1.6; zz += 0.1) {
          const p = { x, z: zz };
          expect(inView(self, s, w, p)).toBe(false);
          expect(fanContains(fan, p)).toBe(false);
        }
    }
  });

  it('drawn fan and the actual visibility test agree (sight-detour, both species)', () => {
    const w = new World(getScenario('sight-detour').world, new Rng(1));
    const rng = new Rng(11);
    for (const sp of SPECIES) {
      const s = PROFILES[sp].senses;
      const fov = (s.fovDeg * Math.PI) / 180;
      let n = 0;
      let agree = 0;
      let paintedButHidden = 0;
      for (let poses = 0; poses < 60; ) {
        const o = { x: rng.range(-w.halfW, w.halfW), z: rng.range(-w.halfD, w.halfD) };
        if (!free(w, o)) continue;
        poses++;
        const h = rng.range(-Math.PI, Math.PI);
        const fan = buildVisionFan(w, o, h, fov, s.visionRange, s.eyeHeight);
        for (let q = 0; q < 600; q++) {
          const a = rng.range(-Math.PI, Math.PI);
          const d = Math.sqrt(rng.next()) * s.visionRange;
          const p = { x: o.x + Math.cos(a) * d, z: o.z + Math.sin(a) * d };
          if (!w.inBounds(p)) continue;
          const vis = inView({ pos: o, heading: h } as never, s, w, p);
          const inF = fanContains(fan, p);
          n++;
          if (vis === inF) agree++;
          else if (inF) paintedButHidden++;
        }
      }
      // 残る差は、光線の間を直線で結ぶことによる縁の誤差 (オープンフィールドでも同程度)
      expect(agree / n).toBeGreaterThan(0.995);
      expect(paintedButHidden / n).toBeLessThan(0.003);
    }
  });
});

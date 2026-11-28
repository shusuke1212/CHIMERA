import { describe, expect, it } from 'vitest';
import { Rng } from '../src/core/rng';
import { QLearner } from '../src/mind/learner';
import { Memory } from '../src/mind/memory';
import { inView, perceive, type Percept } from '../src/mind/perception';
import { PROFILES } from '../src/species/profiles';
import { World, type WorldConfig } from '../src/world/world';

const wallWorld = (): World => {
  const cfg: WorldConfig = {
    width: 20,
    depth: 20,
    obstacles: [{ minX: -0.5, maxX: 0.5, minZ: -5, maxZ: 5, height: 2 }],
    landmarks: [],
    food: { count: 0, energy: 10, respawnDelay: 5 },
  };
  return new World(cfg, new Rng(1));
};

describe('perception', () => {
  const senses = PROFILES.monkey.senses;
  it('is occluded by walls', () => {
    const w = wallWorld();
    const self = { pos: { x: -3, z: 0 }, heading: 0 };
    expect(inView(self, senses, w, { x: 3, z: 0 })).toBe(false);
    expect(inView(self, senses, w, { x: -1, z: 0 })).toBe(true);
  });
  it('respects field of view and range', () => {
    const w = wallWorld();
    const self = { pos: { x: -3, z: 0 }, heading: 0 };
    expect(inView(self, senses, w, { x: -6, z: 0 })).toBe(false); // 真後ろ
    expect(inView({ pos: { x: -9, z: 8 }, heading: 0 }, senses, w, { x: 9, z: 8 })).toBe(false); // 射程外
  });
  it('smells food through walls and points toward it', () => {
    const w = wallWorld();
    w.food.push({ id: 0, pos: { x: 2, z: 0 }, energy: 10, active: true, respawnAt: 0 });
    const p = perceive({ pos: { x: -2, z: 0 }, heading: Math.PI / 2 }, PROFILES.cat.senses, w, [], new Rng(3));
    expect(p.visible.length).toBe(0);
    expect(p.smell.bearing).not.toBeNull();
    // 前方が +z、餌は +x 方向 → 相対角はおよそ -π/2
    expect(p.smell.bearing!).toBeLessThan(-0.8);
  });
});

describe('memory', () => {
  const base: Percept = {
    time: 0, dt: 0.05, pos: { x: 0, z: 0 }, heading: 0, energy01: 1, visible: [],
    smell: { intensity: 0, bearing: null }, blocked: false, stuck: false, arrived: false,
  };
  it('remembers food and forgets it when it is expected but missing', () => {
    const m = new Memory(20, 20, 30);
    m.observe({ ...base, visible: [{ kind: 'food', id: 'food:1', pos: { x: 3, z: 0 }, distance: 3, bearing: 0 }] }, () => true);
    expect(m.nearestRememberedFood({ x: 0, z: 0 })?.id).toBe('food:1');
    m.observe({ ...base, time: 1 }, () => false); // 見えない → 覚えている
    expect(m.working.has('food:1')).toBe(true);
    m.observe({ ...base, time: 2 }, () => true); // 見えるはずなのに無い → 忘れる
    expect(m.working.has('food:1')).toBe(false);
    expect(m.episodes.at(-1)?.type).toBe('food-missing');
  });
  it('tracks food sites and novelty', () => {
    const m = new Memory(20, 20, 30);
    m.recordFood({ x: 5, z: 5 }, 0);
    expect(m.bestFoodSite({ x: 0, z: 0 })?.pos.x).toBeCloseTo(5.5);
    expect(m.novelty({ x: 0, z: 0 })).toBe(1);
    m.observe(base, () => false);
    expect(m.novelty({ x: 0, z: 0 })).toBeLessThan(1);
  });
});

describe('QLearner', () => {
  it('moves values toward reward and round-trips through JSON', () => {
    const l = new QLearner(3, { alpha: 0.5, gamma: 0.9, epsilon: 0 });
    l.update('s', 1, 10, 't', [true, true, true], 1);
    expect(l.values('s')[1]).toBeCloseTo(5);
    const r = l.choose('s', [0, 0, 0], [true, true, true], { rule: 1, q: 1, epsilon: 0 }, new Rng(1));
    expect(r.index).toBe(1);
    const masked = l.choose('s', [0, 0, 0], [true, false, true], { rule: 1, q: 1, epsilon: 0 }, new Rng(1));
    expect(masked.index).not.toBe(1);
    expect(QLearner.fromJSON(JSON.parse(JSON.stringify(l.toJSON()))).values('s')[1]).toBeCloseTo(5);
  });
});

describe('World.rayDistance', () => {
  it('stops at walls and arena bounds', () => {
    const w = wallWorld();
    expect(w.rayDistance({ x: -3, z: 0 }, 0, 10)).toBeCloseTo(2.5, 1);
    expect(w.rayDistance({ x: -3, z: 0 }, Math.PI, 20)).toBeCloseTo(7, 1);
    expect(w.rayDistance({ x: -3, z: 8 }, 0, 4)).toBe(4);
  });
});

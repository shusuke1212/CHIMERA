import { describe, expect, it } from 'vitest';
import { bodySense } from '../src/agent/agent';
import { Body, type MotorCommand } from '../src/body/body';
import { freeDistance, reflexSpeedLimit } from '../src/body/reflex';
import { wrapAngle } from '../src/core/math';
import { Rng } from '../src/core/rng';
import type { Species } from '../src/core/types';
import { DEFAULT_CONFIG, createSimulation } from '../src/experiment/runner';
import { PROFILES } from '../src/species/profiles';
import { World, type WorldConfig } from '../src/world/world';

const DT = 0.05;
const box = (cx: number, cz: number, w: number, d: number, height: number) => ({ minX: cx - w / 2, maxX: cx + w / 2, minZ: cz - d / 2, maxZ: cz + d / 2, height });
const world = (obstacles: ReturnType<typeof box>[] = []) =>
  new World({ width: 30, depth: 30, obstacles, landmarks: [], food: { count: 0, energy: 0, respawnDelay: 0, patches: [] } } as unknown as WorldConfig, new Rng(1));

/** 行動主体と同じ順序で 1 ステップ進める: 命令 → 感覚 (move のときだけ) → 身体 */
function step(body: Body, w: World, species: Species, cmd: MotorCommand): void {
  body.command(cmd);
  body.sense = cmd.kind === 'move' ? bodySense({ pos: body.pos, heading: body.heading, gaze: body.gaze }, PROFILES[species].senses, w) : null;
  body.step(DT, w);
}

const SPECIES: Species[] = ['monkey', 'cat'];

describe('AF-1 move: the body follows direction, speed and gait within its capabilities', () => {
  it.each(SPECIES)('turns toward the direction and reaches the requested speed without exceeding limits (%s)', (sp) => {
    const p = PROFILES[sp].body;
    const w = world();
    const b = new Body(p, { x: 0, z: -14 }, 0);
    let prevH = b.heading;
    let prevV = b.speed;
    for (let i = 0; i < 80; i++) {
      step(b, w, sp, { kind: 'move', direction: Math.PI / 2, speed: 10, gait: 'walk' });
      expect(Math.abs(wrapAngle(b.heading - prevH))).toBeLessThanOrEqual(p.turnRate * DT + 1e-9);
      expect(Math.abs(b.speed - prevV)).toBeLessThanOrEqual(p.accel * DT + 1e-9);
      expect(b.speed).toBeLessThanOrEqual(p.walkSpeed + 1e-9);
      prevH = b.heading;
      prevV = b.speed;
    }
    expect(b.heading).toBeCloseTo(Math.PI / 2, 6);
    expect(b.speed).toBeCloseTo(p.walkSpeed, 6);
    for (let i = 0; i < 60; i++) step(b, w, sp, { kind: 'move', direction: Math.PI / 2, speed: 10, gait: 'run' });
    expect(b.speed).toBeCloseTo(p.runSpeed, 6);
    // 座標の目標が無いので、到着・行き詰まりの判定は立たない
    expect(b.arrived).toBe(false);
    expect(b.stuck).toBe(false);
  });

  it('turns in place before moving when the direction is behind, and backs up no faster than the back speed', () => {
    const p = PROFILES.monkey.body;
    const w = world();
    const b = new Body(p, { x: 0, z: 0 }, 0);
    step(b, w, 'monkey', { kind: 'move', direction: Math.PI, speed: 1.6, gait: 'walk' });
    expect(b.speed).toBe(0); // 真後ろの向きでは、向きが前の半分に入るまで進まない
    for (let i = 0; i < 40; i++) step(b, w, 'monkey', { kind: 'idle' });
    const b2 = new Body(p, { x: 0, z: 0 }, 0);
    for (let i = 0; i < 40; i++) step(b2, w, 'monkey', { kind: 'move', direction: 0, speed: -5, gait: 'walk' });
    expect(b2.speed).toBeCloseTo(-p.backSpeed, 6);
    expect(b2.pos.x).toBeLessThan(0); // 向きはそのままで後ろへ動く
    expect(b2.heading).toBeCloseTo(0, 9);
  });

  it('the head is controlled independently of the travel direction', () => {
    const sp = 'monkey';
    const p = PROFILES[sp].body;
    const w = world();
    const b = new Body(p, { x: 0, z: 0 }, 0);
    for (let i = 0; i < 60; i++) step(b, w, sp, { kind: 'move', direction: 0, speed: 1.6, gait: 'walk', look: 1.2 });
    expect(b.heading).toBeCloseTo(0, 6);
    expect(b.gaze).toBeCloseTo(1.2, 6);
    expect(b.pos.z).toBeCloseTo(0, 9);
  });
});

describe('AF-1 reflex: slows and stops from the individual’s own senses, never chooses a direction', () => {
  it.each(
    SPECIES.flatMap((sp) => [
      [sp, 'tall', 1.5, 'walk'],
      [sp, 'low', 0.25, 'run'],
    ] as const),
  )('stops in front of a %s/%s wall without touching it and keeps the commanded direction (%s, %s)', (sp, _k, height, gait) => {
    const p = PROFILES[sp].body;
    const w = world([box(0, 5, 10, 0.4, height)]);
    const b = new Body(p, { x: 0, z: 0 }, Math.PI / 2);
    let limited = 0;
    let contact = 0;
    for (let i = 0; i < 200; i++) {
      step(b, w, sp, { kind: 'move', direction: Math.PI / 2, speed: 10, gait });
      if (b.reflexLimited) limited++;
      if (b.contactAngle !== null) contact++;
      expect(b.heading).toBeCloseTo(Math.PI / 2, 9); // 反射は向きを変えない
    }
    expect(limited).toBeGreaterThan(0);
    expect(contact).toBe(0);
    expect(b.speed).toBeCloseTo(0, 6);
    const gap = 5 - 0.2 - (b.pos.z + p.radius);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(0.15);
    // 止まった後も同じ命令なら止まり続ける (専用の回避は無い)。向きを変えれば再び動き出す
    for (let i = 0; i < 40; i++) step(b, w, sp, { kind: 'move', direction: 0, speed: 10, gait: 'walk' });
    expect(b.pos.x).toBeGreaterThan(1);
    expect(b.speed).toBeGreaterThan(0.5);
  });

  it('unknown is not danger: backing toward an unseen wall is limited only by contact', () => {
    const p = PROFILES.monkey.body;
    const w = world([box(0, -3, 10, 0.4, 1.5)]);
    const b = new Body(p, { x: 0, z: 0 }, Math.PI / 2); // 壁は背中側 (視野の外)
    let firstContact = -1;
    for (let i = 0; i < 200; i++) {
      step(b, w, 'monkey', { kind: 'move', direction: Math.PI / 2, speed: -5, gait: 'walk' });
      if (firstContact < 0 && b.contactAngle !== null) firstContact = i;
      if (firstContact < 0) expect(b.reflexLimited).toBe(false);
    }
    expect(firstContact).toBeGreaterThan(0);
    // 触れた後は、触れた側へ進む速さは反射で抑えられる
    expect(b.reflexLimited).toBe(true);
    expect(b.speed).toBeCloseTo(0, 6);
  });

  it('noise in the commanded direction does not make the body sweep (no reversal of the turning side)', () => {
    const sp = 'monkey';
    const p = PROFILES[sp].body;
    const w = world([box(0, 3.75, 10, 0.4, 0.25)]);
    const b = new Body(p, { x: 0.5, z: 0 }, Math.PI / 2);
    const rng = new Rng(7);
    let maxNoise = 0;
    let maxDev = 0;
    for (let i = 0; i < 400; i++) {
      // 推定位置の揺れに相当する向きの揺れ (標準偏差 約 3°)
      const noise = (rng.next() + rng.next() + rng.next() - 1.5) * 0.1;
      maxNoise = Math.max(maxNoise, Math.abs(noise));
      step(b, w, sp, { kind: 'move', direction: Math.PI / 2 + noise, speed: 10, gait: 'run' });
      if (i >= 60) maxDev = Math.max(maxDev, Math.abs(wrapAngle(b.heading - Math.PI / 2)));
    }
    // 身体は命令の揺れをそのまま追うだけで、増幅しない (C 系の回避では ±92° の入れ替えで 130° 以上振れた場面)。
    // 揺れを滑らかにするのは知能の側 (docs/DESIGN_AFFORDANCE.md §7.2) で、身体は向きを選ばない
    expect(maxDev).toBeLessThanOrEqual(maxNoise + 1e-9);
    expect(b.contactAngle).toBeNull();
    expect(b.speed).toBeLessThan(0.2);
  });

  it('the reflex geometry: distance until the body circle touches a sensed surface point', () => {
    const base = { radius: 0.35, accel: 6, latency: 0, stepHeight: 0, contactAngle: null };
    const ray = (bearing: number, distance: number) => ({ heading: 0, rays: [{ bearing, distance, height: 1 }] });
    expect(freeDistance({ ...base, motionAngle: 0, sense: ray(0, 2) })).toBeCloseTo(1.65, 9);
    expect(freeDistance({ ...base, motionAngle: 0, sense: ray(Math.PI / 2, 0.5) })).toBe(Infinity); // 横の面は進路の外
    expect(freeDistance({ ...base, motionAngle: 0, sense: { heading: 0, rays: [{ bearing: 0, distance: 3, height: null }] } })).toBe(Infinity); // 当たらない = 分からない
    expect(freeDistance({ ...base, motionAngle: 0, sense: { heading: 0, rays: [{ bearing: 0, distance: 1, height: 0 }] } })).toBe(Infinity); // 越えられる段差以下は障害ではない
    expect(freeDistance({ ...base, motionAngle: 0, sense: null, contactAngle: 0.3 })).toBeCloseTo(0, 9);
    expect(freeDistance({ ...base, motionAngle: 0, sense: null, contactAngle: Math.PI / 2 + 0.01 })).toBe(Infinity);
    expect(reflexSpeedLimit({ ...base, motionAngle: 0, sense: ray(0, 2) })).toBeCloseTo(Math.sqrt(2 * 6 * 1.6), 9);
  });
});

describe('AF-1 separation from the true world and from existing models', () => {
  it('a move step does not query the terrain (only the physics of collision)', () => {
    const w = world([box(0, 3, 10, 0.4, 1.5)]);
    const b = new Body(PROFILES.monkey.body, { x: 0, z: 0 }, Math.PI / 2);
    const cmd: MotorCommand = { kind: 'move', direction: Math.PI / 2, speed: 3, gait: 'run' };
    const ww = w as unknown as Record<string, unknown>;
    for (let i = 0; i < 120; i++) {
      b.command(cmd);
      b.sense = bodySense({ pos: b.pos, heading: b.heading, gaze: b.gaze }, PROFILES.monkey.senses, w);
      const saved: Record<string, unknown> = {};
      for (const k of ['lineOfSight', 'visibleFrom', 'firstSurface', 'isFree', 'inBounds']) {
        saved[k] = ww[k];
        ww[k] = () => {
          throw new Error(`terrain query ${k} during a move step`);
        };
      }
      try {
        b.step(DT, w);
      } finally {
        Object.assign(ww, saved);
      }
    }
    expect(b.pos.z).toBeGreaterThan(1);
  });

  it('existing models never use move: no body sense is computed and the reflex stays idle', () => {
    for (const mindModel of ['v0.1', 'drives', 'b1', 'c2b1'] as const) {
      const sim = createSimulation({ ...DEFAULT_CONFIG, scenarioId: 'sight-detour', mindModel }, 0);
      const b = sim.agents[0].body;
      for (let i = 0; i < 400; i++) {
        sim.step();
        expect(b.cmd.kind).not.toBe('move');
        expect(b.sense).toBeNull();
        expect(b.reflexLimit).toBe(Infinity);
      }
    }
  });
});

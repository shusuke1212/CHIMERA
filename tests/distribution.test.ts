import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_VERSION, BUILD_INFO } from '../src/experiment/buildInfo';
import {
  DEFAULT_CONFIG,
  buildResult,
  conditionsFile,
  createSimulation,
  parseSaved,
  restoreMinds,
  runExperiment,
  toCSV,
} from '../src/experiment/runner';

const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));

describe('build info and experiment metadata', () => {
  it('app version matches package.json', () => {
    expect(APP_VERSION).toBe(pkg.version);
    expect(BUILD_INFO.version).toBe(pkg.version);
  });

  it('records version, commit, dates, seed and conditions', () => {
    const cfg = { ...DEFAULT_CONFIG, seed: 9, scenarioId: 'occluded-rooms', species: 'cat' as const, trials: 1 };
    const r = runExperiment(cfg);
    const withTimes = buildResult(cfg, r.trials, new Map(), { startedAt: '2026-11-29T00:00:00.000Z', savedAt: '2026-11-29T00:05:00.000Z' });
    expect(withTimes.meta).toMatchObject({
      app: { name: 'CHIMERA', version: pkg.version },
      startedAt: '2026-11-29T00:00:00.000Z',
      savedAt: '2026-11-29T00:05:00.000Z',
      seed: 9,
      conditions: { scenarioId: 'occluded-rooms', species: 'cat', learning: false, mode: 'rule-only', smell: false },
    });
    expect(typeof withTimes.meta!.app.commit).toBe('string');
    expect(conditionsFile(cfg).meta?.seed).toBe(9);
  });

  it('appends new CSV columns after the existing ones', () => {
    const r = runExperiment({ ...DEFAULT_CONFIG, trials: 1 });
    const [head, row] = toCSV({ ...r, trials: [{ ...r.trials[0], recordedAt: '2026-11-29T00:00:00.000Z' }] }).split('\n');
    const cols = head.split(',');
    expect(cols.slice(0, 14)).toEqual([
      'trial', 'seed', 'scenario', 'mode', 'agent', 'species', 'targets_reached', 'time_to_first_target',
      'distance', 'coverage', 'final_energy', 'survived', 'survival_time', 'fingerprint',
    ]);
    expect(cols.slice(14, 17)).toEqual(['recorded_at', 'app_version', 'git_commit']);
    // v0.2.0 で末尾に追加
    expect(cols[17]).toBe('mind_model');
    expect(cols.at(-1)).toBe('mean_curiosity');
    expect(row.split(',')[14]).toBe('2026-11-29T00:00:00.000Z');
  });
});

describe('compatibility with v0.1.0 files', () => {
  const old = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'experiment-v0.1.0.json'), 'utf8'));

  it('loads experiment data saved by v0.1.0 (no meta)', () => {
    expect(old.meta).toBeUndefined();
    const { config, result } = parseSaved(old);
    expect(result?.trials).toHaveLength(2);
    expect(restoreMinds(result!.minds).size).toBe(1);
    // 読み込んだ条件で再実行すると、当時と同じ指紋になる
    const fp = createSimulation(config, 0).runToEnd().fingerprint;
    expect(fp).toBe(old.trials[0].fingerprint);
  });

  it('writes CSV for old data without failing', () => {
    const row = toCSV(old).split('\n')[1].split(',');
    const head = toCSV(old).split('\n')[0].split(',');
    expect(row).toHaveLength(head.length);
    expect(row.slice(14).every((x) => x === '')).toBe(true);
  });
});

describe('backup server (distribution/serve.mjs)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chimera-serve-'));
  let proc: ReturnType<typeof spawn>;
  let base = '';
  const get = (path: string) =>
    new Promise<{ status: number; body: string }>((ok, ng) => {
      const u = new URL(base);
      request({ host: u.hostname, port: u.port, path, method: 'GET' }, (res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
      })
        .on('error', ng)
        .end();
    });

  beforeAll(async () => {
    copyFileSync(join(__dirname, '..', 'distribution', 'serve.mjs'), join(dir, 'serve.mjs'));
    writeFileSync(join(dir, 'CHIMERA.html'), '<!doctype html><title>t</title>');
    writeFileSync(join(dir, 'secret.json'), '{}');
    proc = spawn(process.execPath, ['serve.mjs', '28765'], { cwd: dir });
    base = await new Promise<string>((ok) =>
      proc.stdout!.on('data', (d: Buffer) => {
        const m = /http:\/\/127\.0\.0\.1:\d+\//.exec(d.toString());
        if (m) ok(m[0]);
      }),
    );
  });
  afterAll(() => proc?.kill());

  it('listens only on 127.0.0.1 and serves CHIMERA.html at /', async () => {
    expect(base.startsWith('http://127.0.0.1:')).toBe(true);
    const r = await get('/');
    expect(r.status).toBe(200);
    expect(r.body).toContain('<title>t</title>');
  });

  it('refuses paths outside the folder and non-allowed files', async () => {
    expect((await get('/../package.json')).status).toBe(404);
    expect((await get('/%2e%2e/package.json')).status).toBe(404);
    expect((await get('/secret.json')).status).toBe(404);
  });
});

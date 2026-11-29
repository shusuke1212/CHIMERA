import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** scripts/assemble-pages.mjs (公開サイトの組み立て) のテスト */
const SCRIPT = join(__dirname, '..', 'scripts', 'assemble-pages.mjs');
const run = (args: string[]) => execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', stdio: 'pipe' });

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'chimera-pages-'));
  // v0.1.1 形式 (単一 HTML の ZIP を展開したもの)
  mkdirSync(join(dir, 'releases', 'v0.1.1', 'CHIMERA-v0.1.1'), { recursive: true });
  writeFileSync(join(dir, 'releases', 'v0.1.1', 'CHIMERA-v0.1.1', 'CHIMERA.html'), '<!doctype html><title>v011</title>');
  writeFileSync(join(dir, 'releases', 'v0.1.1', 'CHIMERA-v0.1.1', 'VERSION.txt'), '﻿CHIMERA\r\nversion: 0.1.1\r\ncommit: 04cd916a\r\nbuilt_at: 2026-11-29T00:19:35Z\r\n');
  // 複数ファイル形式の安定版
  mkdirSync(join(dir, 'releases', 'v0.10.0', 'assets'), { recursive: true });
  writeFileSync(join(dir, 'releases', 'v0.10.0', 'index.html'), '<!doctype html><title>v0100</title>');
  writeFileSync(join(dir, 'releases', 'v0.10.0', 'assets', 'a.js'), 'x');
  writeFileSync(join(dir, 'releases', 'v0.10.0', 'version.json'), JSON.stringify({ version: '0.10.0', commit: 'abcdef12' }));
  // プレリリースは安定版にしない
  mkdirSync(join(dir, 'releases', 'v0.11.0-rc.1'), { recursive: true });
  writeFileSync(join(dir, 'releases', 'v0.11.0-rc.1', 'index.html'), 'rc');
  // main
  mkdirSync(join(dir, 'main'), { recursive: true });
  writeFileSync(join(dir, 'main', 'index.html'), '<!doctype html><title>main</title>');
  writeFileSync(join(dir, 'main', 'version.json'), JSON.stringify({ version: '0.2.0-dev.2', commit: '1234567890' }));
  return dir;
}

describe('assemble-pages', () => {
  it('builds landing page, stable (latest by semver), all versions and main', () => {
    const d = fixture();
    run(['--main', join(d, 'main'), '--releases', join(d, 'releases'), '--out', join(d, 'site')]);
    const site = join(d, 'site');
    const index = JSON.parse(readFileSync(join(site, 'versions.json'), 'utf8'));
    expect(index.stable.tag).toBe('v0.10.0'); // 0.10 > 0.1.1 (文字列順ではなく版番号順)
    expect(index.versions.map((v: { tag: string }) => v.tag)).toEqual(['v0.1.1', 'v0.10.0']);
    expect(readFileSync(join(site, 'stable', 'index.html'), 'utf8')).toContain('v0100');
    // 単一 HTML の版は CHIMERA.html をそのまま残し、index.html としても置く
    expect(readFileSync(join(site, 'versions', 'v0.1.1', 'CHIMERA.html'), 'utf8')).toContain('v011');
    expect(readFileSync(join(site, 'versions', 'v0.1.1', 'index.html'), 'utf8')).toContain('v011');
    expect(index.versions[0].info.commit).toBe('04cd916a');
    expect(readFileSync(join(site, 'main', 'index.html'), 'utf8')).toContain('main');
    expect(existsSync(join(site, '.nojekyll'))).toBe(true);
    const landing = readFileSync(join(site, 'index.html'), 'utf8');
    expect(landing).toContain('./stable/');
    expect(landing).toContain('./main/');
    expect(landing).toContain('./versions/v0.1.1/');
    expect(landing).toContain("default-src 'none'");
    expect(landing).not.toContain('<script');
  });

  it('refuses to deploy when a previously published version changed or disappeared', () => {
    const d = fixture();
    run(['--main', join(d, 'main'), '--releases', join(d, 'releases'), '--out', join(d, 'site1')]);
    const prev = join(d, 'site1', 'versions.json');
    // 変更なし → 成功
    expect(run(['--main', join(d, 'main'), '--releases', join(d, 'releases'), '--out', join(d, 'site2'), '--previous', prev])).toContain('unchanged');
    // 過去の版のファイルが変わった → 失敗
    writeFileSync(join(d, 'releases', 'v0.1.1', 'CHIMERA-v0.1.1', 'CHIMERA.html'), 'tampered');
    expect(() => run(['--main', join(d, 'main'), '--releases', join(d, 'releases'), '--out', join(d, 'site3'), '--previous', prev])).toThrow();
  });
});

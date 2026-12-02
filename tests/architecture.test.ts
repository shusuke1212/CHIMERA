import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** 設計原則 (CLAUDE.md) をコード上で機械的に守らせるためのテスト */
const SRC = join(__dirname, '..', 'src');
const files = (dir: string): string[] =>
  readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? files(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : [],
  );
const read = (f: string) => readFileSync(join(SRC, f), 'utf8');
/** コメントを除いたコード本体 */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const imports = (f: string) => [...read(f).matchAll(/from '([^']+)'/g)].map((m) => m[1]);
const simulationSide = files('.').filter((f) => !f.startsWith('render') && !f.startsWith('ui') && f !== 'main.ts');

describe('architecture', () => {
  it('simulation code does not depend on Three.js or the DOM', () => {
    for (const f of simulationSide) {
      expect(imports(f).filter((i) => i.startsWith('three')), f).toEqual([]);
      expect(code(f), f).not.toMatch(/\b(document|window)\./);
    }
  });

  it('simulation code uses only the seeded RNG and no wall clock', () => {
    for (const f of simulationSide) expect(code(f), f).not.toMatch(/Math\.random|Date\.now|performance\.now/);
  });

  it('decision, memory and learning never read the World (only Percept)', () => {
    for (const f of ['mind/brain.ts', 'mind/memory.ts', 'mind/learner.ts', 'mind/options.ts', 'mind/drives.ts', 'mind/driveBrain.ts', 'mind/mind.ts', 'mind/attention.ts', 'mind/spatialKnowledge.ts', 'mind/beliefs.ts', 'mind/goalBrain.ts', 'mind/spaceBelief.ts', 'mind/traversal.ts', 'mind/motorEpisodes.ts']) {
      expect(imports(f).filter((i) => i.includes('world')), f).toEqual([]);
    }
  });

  it('(AF-1) the body reflex never reads the World: it decides from the senses it is given', () => {
    expect(imports('body/reflex.ts')).toEqual([]);
    expect(code('body/reflex.ts')).not.toMatch(/\bworld\b/i);
  });

  it('motor control does not depend on the mind', () => {
    for (const f of files('body')) expect(imports(f).filter((i) => i.includes('mind')), f).toEqual([]);
  });
});

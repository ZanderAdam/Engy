import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bundleModScript } from './bundle';
import type { ModInfo } from './loader';

const mod = { name: 'Demo' } as ModInfo;

function bundle(files: Record<string, string>, entry = 'main.tsx') {
  const read: string[] = [];
  const script = bundleModScript(mod, entry, async (file) => {
    read.push(file);
    return file in files ? Buffer.from(files[file]) : null;
  });
  return { script, read };
}

describe('mod bundle', () => {
  it('[FR-MODS-230] should bundle TSX with relative imports, index files, JSON, CSS and React', async () => {
    const { script } = bundle({
      'main.tsx': [
        "import { createRoot } from 'react-dom/client';",
        "import { Title } from './ui';",
        "import data from './data.json';",
        "import './style.css';",
        'createRoot(document.body).render(<Title text={data.title} />);',
      ].join('\n'),
      'ui/index.tsx': 'export const Title = (p: { text: string }) => <h1>{p.text}</h1>;',
      'data.json': '{ "title": "from-json" }',
      'style.css': 'h1 { color: rebeccapurple; }',
    });

    const output = await script;

    expect(output).toContain('from-json');
    expect(output).toContain('rebeccapurple');
    expect(output).toContain('createRoot');
    expect(output).toContain('sourceMappingURL=data:');
    expect(output).not.toContain('did not build');
  });

  it('[FR-MODS-240] should refuse an import that leaves the served folder, without reading it', async () => {
    const { script, read } = bundle(
      { 'main.tsx': "import x from '../secret';\nconsole.log(x);" },
      'main.tsx',
    );

    await expect(script).resolves.toContain('It leaves the folder that the mod serves');
    expect(read.every((file) => !file.includes('secret'))).toBe(true);
  });

  it.each(['lodash', '/etc/passwd', 'node:fs', 'react/../left-pad'])(
    '[FR-MODS-240] should refuse the import %s',
    async (name) => {
      const { script } = bundle({ 'main.tsx': `import x from '${name}';\nconsole.log(x);` });

      await expect(script).resolves.toContain('or a server mod for npm packages');
    },
  );

  it('should not read a source map file that a module names', async () => {
    const secret = path.join(os.tmpdir(), `engy-bundle-${process.pid}.map`);
    fs.writeFileSync(
      secret,
      JSON.stringify({
        version: 3,
        sources: ['s'],
        sourcesContent: ['the-token'],
        mappings: 'AAAA',
      }),
    );

    const output = await bundle({ 'main.tsx': `console.log(1);\n//# sourceMappingURL=${secret}` })
      .script;
    fs.rmSync(secret);

    const inline = output!.split('base64,')[1];
    expect(Buffer.from(inline, 'base64').toString()).not.toContain('the-token');
  });

  it('[FR-MODS-240] should show a syntax error with its file and line', async () => {
    const { script } = bundle({ 'main.tsx': 'const a = 1;\nconst = 2;' });

    const output = await script;

    expect(output).toContain('did not build');
    expect(output).toContain('main.tsx:2:');
  });

  it('should answer null for a missing entry', async () => {
    await expect(bundle({}).script).resolves.toBeNull();
  });
});

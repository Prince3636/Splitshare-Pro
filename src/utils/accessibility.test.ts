import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Accessibility Baseline Guards', () => {
  it('allows pinch-to-zoom in index.html viewport meta tag (no user-scalable=no or maximum-scale)', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
    const viewportMatch = html.match(/<meta\s+name="viewport"\s+content="([^"]+)"/i);
    expect(viewportMatch).toBeTruthy();
    const content = viewportMatch![1].toLowerCase();
    expect(content).not.toContain('user-scalable=no');
    expect(content).not.toContain('maximum-scale=');
  });

  it('avoids low-contrast text-slate-400 in UI components', () => {
    const componentsDir = path.resolve(process.cwd(), 'src/components');
    const matches: string[] = [];
    const scan = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (/\.tsx$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf-8');
          if (text.includes('text-slate-400')) {
            matches.push(path.relative(process.cwd(), full));
          }
        }
      }
    };
    scan(componentsDir);
    expect(matches).toEqual([]);
  });
});

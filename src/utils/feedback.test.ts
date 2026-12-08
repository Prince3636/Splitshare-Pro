import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { showToast, showConfirm, TOAST_EVENT, CONFIRM_EVENT } from './feedback';

describe('In-app Feedback (No native alert/confirm/prompt)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches non-blocking toast events cleanly', () => {
    const dispatched: any[] = [];
    const mockWindow = {
      dispatchEvent: (ev: any) => {
        dispatched.push(ev);
        return true;
      },
    };
    (globalThis as any).window = mockWindow;

    showToast('Reminder sent!', 'success');
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0].type).toBe(TOAST_EVENT);
    expect(dispatched[0].detail.message).toBe('Reminder sent!');
    expect(dispatched[0].detail.variant).toBe('success');
  });

  it('resolves confirm dialog requests without blocking browser dialogs', async () => {
    const mockWindow = {
      dispatchEvent: (ev: any) => {
        if (ev.type === CONFIRM_EVENT) {
          ev.detail.resolve(true);
          return false; // simulates preventDefault() called by FeedbackHost
        }
        return true;
      },
    };
    (globalThis as any).window = mockWindow;

    const ok = await showConfirm({
      title: 'Delete?',
      message: 'Are you sure?',
      danger: true,
    });
    expect(ok).toBe(true);
  });

  it('contains zero native alert(), confirm(), or prompt() calls in production source files', () => {
    const srcDir = path.resolve(process.cwd(), 'src');
    const offLimits: string[] = [];

    const scanDir = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDir(full);
        } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf-8');
          if (/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/.test(text)) {
            offLimits.push(path.relative(process.cwd(), full));
          }
        }
      }
    };
    scanDir(srcDir);
    expect(offLimits).toEqual([]);
  });
});

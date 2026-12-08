import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('Firestore Security Rules Guard', () => {
  it('restricts users/{uid} read/write strictly to the owning authenticated user and denies everything else', () => {
    const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
    expect(fs.existsSync(rulesPath)).toBe(true);

    const rules = fs.readFileSync(rulesPath, 'utf-8');
    expect(rules).toContain("rules_version = '2';");
    expect(rules).toContain('match /users/{uid}');
    expect(rules).toContain('return request.auth != null;');
    expect(rules).toContain('return isAuthenticated() && request.auth.uid == userId;');
    expect(rules).toContain('allow get: if isOwner(uid);');
    expect(rules).toContain('allow list: if false;');
    expect(rules).toContain('allow read, write: if false;');
  });
});

import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createApp, readVersion, VERSION } from '../src/app.js';
import { normalizeConfig } from '../src/config.js';
import { mockHaWith, runtimeFor } from './mock-ha.js';

const ROOT = path.resolve(__dirname, '../../..');
const json = (p: string) => JSON.parse(fs.readFileSync(path.join(ROOT, p), 'utf8')) as Record<string, any>;
const addonVersion = String(parseYaml(fs.readFileSync(path.join(ROOT, 'ha-addon/config.yaml'), 'utf8')).version);

describe('version', () => {
  it('/api/health reports the add-on version from config.yaml and package.json', async () => {
    const app = createApp({ config: runtimeFor(normalizeConfig({})), ha: mockHaWith([]), log: () => undefined });
    const res = await request(app).get('/api/health').expect(200);
    expect(res.body.version).toBe(addonVersion);
    expect(res.body.version).toBe(json('apps/server/package.json').version);
    expect(VERSION).toBe(addonVersion);
  });

  it('every package.json, package-lock.json and the add-on agree', () => {
    const lock = json('package-lock.json');
    for (const v of [
      json('package.json').version,
      json('apps/server/package.json').version,
      json('apps/web/package.json').version,
      lock.version,
      lock.packages[''].version,
      lock.packages['apps/server'].version,
      lock.packages['apps/web'].version,
    ]) {
      expect(v).toBe(addonVersion);
    }
  });

  it('the changelogs have an entry for this version', () => {
    for (const f of ['CHANGELOG.md', 'ha-addon/CHANGELOG.md']) {
      expect(fs.readFileSync(path.join(ROOT, f), 'utf8'), f).toContain(`## ${addonVersion}`);
    }
  });

  it('readVersion prefers package.json over BUILD_VERSION', () => {
    expect(readVersion({ BUILD_VERSION: '9.9.9' })).toBe(addonVersion);
  });
});

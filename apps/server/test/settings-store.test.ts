import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  atomicWriteFileSync,
  DEFAULT_SCREEN_SETTINGS,
  resolveSettingsPath,
  settingsPatchSchema,
  SettingsStore,
} from '../src/settings/store.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skylight-settings-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('settings patch validation', () => {
  it('accepts valid values, nulls (reset) and normalizes times', () => {
    const r = settingsPatchSchema.parse({ brightness: 40, dimStart: '7:05', screensaverIdleMinutes: null });
    expect(r).toEqual({ brightness: 40, dimStart: '07:05', screensaverIdleMinutes: null });
  });

  it('rejects out-of-range values, bad times and unknown keys', () => {
    for (const bad of [
      { brightness: 101 },
      { brightness: 50.5 },
      { screensaverIntervalSeconds: 4 },
      { screensaverIntervalSeconds: 3601 },
      { screensaverIdleMinutes: 1441 },
      { dimLevel: -1 },
      { dimEnd: '24:00' },
      { screenOffTime: null },
      { screenOnEnabled: 'yes' },
      { brightness_service: 'rest_command.x' },
    ]) {
      expect(settingsPatchSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('SettingsStore', () => {
  it('persists per screen and reloads; screens are isolated', () => {
    const file = path.join(dir, 'settings.json');
    const a = new SettingsStore({ path: file, log: () => undefined });
    a.update('kitchen', { brightness: 30, screenOffEnabled: true });
    a.update('hallway', { dimLevel: 10 });
    const b = new SettingsStore({ path: file, log: () => undefined });
    expect(b.get('kitchen')).toMatchObject({ brightness: 30, screenOffEnabled: true, dimLevel: null });
    expect(b.get('hallway')).toMatchObject({ brightness: null, dimLevel: 10, screenOffEnabled: false });
    expect(b.get('default')).toEqual(DEFAULT_SCREEN_SETTINGS);
    expect(b.updatedAt('kitchen')).toMatch(/^\d{4}-/);
    expect(b.updatedAt('default')).toBeNull();
  });

  it('writes atomically (no temp files left, valid JSON)', () => {
    const file = path.join(dir, 'nested', 'settings.json');
    const s = new SettingsStore({ path: file, log: () => undefined });
    s.update('kitchen', { brightness: 1 });
    s.markFired('kitchen:screen_off', '2026-01-01 23:00');
    s.updatePackage({ dismissedAt: '2026-01-01T10:00:00.000Z' });
    expect(fs.readdirSync(path.dirname(file))).toEqual(['settings.json']);
    const body = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(body.version).toBe(1);
    expect(body.scheduler.lastFired['kitchen:screen_off']).toBe('2026-01-01 23:00');
    expect(body.package.dismissedAt).toBe('2026-01-01T10:00:00.000Z');
  });

  it('atomicWriteFileSync replaces the file via rename and cleans up on failure', () => {
    const file = path.join(dir, 'x.json');
    fs.writeFileSync(file, 'old');
    atomicWriteFileSync(file, 'new');
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => atomicWriteFileSync(file, 'newer')).toThrow('boom');
    rename.mockRestore();
    expect(fs.readFileSync(file, 'utf8')).toBe('new');
    expect(fs.readdirSync(dir)).toEqual(['x.json']);
  });

  it('a corrupt file is logged and replaced by defaults, without crashing', () => {
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, '{ not json');
    const log = vi.fn();
    const s = new SettingsStore({ path: file, log });
    expect(s.get('kitchen')).toEqual(DEFAULT_SCREEN_SETTINGS);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/not valid JSON/));
  });

  it('drops only the invalid screen records', () => {
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, screens: { kitchen: { brightness: 500 }, hallway: { brightness: 20 } } }),
    );
    const log = vi.fn();
    const s = new SettingsStore({ path: file, log });
    expect(s.get('kitchen').brightness).toBeNull();
    expect(s.get('hallway').brightness).toBe(20);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/kitchen/));
  });

  it('keeps working in memory when the file cannot be written', () => {
    const blocker = path.join(dir, 'file');
    fs.writeFileSync(blocker, 'x');
    const log = vi.fn();
    const s = new SettingsStore({ path: path.join(blocker, 'settings.json'), log });
    s.update('kitchen', { brightness: 10 });
    expect(s.get('kitchen').brightness).toBe(10);
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/could not write/));
  });

  it('resolveSettingsPath: SETTINGS_PATH, /data when writable, else tmp', () => {
    const yes = { exists: () => true, writable: () => true };
    const no = { exists: () => true, writable: () => false };
    expect(resolveSettingsPath({ SETTINGS_PATH: '/tmp/s.json' }, yes)).toBe('/tmp/s.json');
    expect(resolveSettingsPath({}, yes)).toBe('/data/settings.json');
    expect(resolveSettingsPath({}, no)).toBe(path.join(os.tmpdir(), 'skylight-dashboard', 'settings.json'));
  });
});

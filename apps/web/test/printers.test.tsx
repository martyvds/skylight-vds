import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { demoConfig, demoPrinters } from '../src/lib/demo';
import {
  formatDuration,
  formatRemainingTime,
  normalizePrinterState,
  parseProgress,
  printerIsActive,
  printerTask,
} from '../src/lib/printers';
import type { PrinterStatus } from '../src/lib/types';
import { printerEntityIds, printerImageUrl, PrintersBody } from '../src/widgets/printers';

// TZ is America/New_York (vitest.config.ts). 5:00 PM local.
const NOW = new Date(2026, 0, 15, 17, 0, 0).getTime();

describe('normalizePrinterState', () => {
  it.each([
    ['init', 'preparing', 'Preparing', 'sky'],
    ['prepare', 'preparing', 'Preparing', 'sky'],
    ['slicing', 'preparing', 'Preparing', 'sky'],
    ['running', 'printing', 'Printing', 'accent'],
    ['printing', 'printing', 'Printing', 'accent'],
    ['pause', 'paused', 'Paused', 'amber'],
    ['paused', 'paused', 'Paused', 'amber'],
    ['finish', 'finished', 'Finished', 'emerald'],
    ['finished', 'finished', 'Finished', 'emerald'],
    ['failed', 'error', 'Error', 'rose'],
    ['error', 'error', 'Error', 'rose'],
    ['idle', 'idle', 'Idle', 'muted'],
    ['offline', 'offline', 'Offline', 'muted'],
    ['unknown', 'offline', 'Offline', 'muted'],
    ['unavailable', 'offline', 'Offline', 'muted'],
    ['something_new', 'offline', 'Offline', 'muted'],
  ])('status %s → %s', (status, key, label, tone) => {
    expect(normalizePrinterState({ status, online: 'on', error: 'off' })).toEqual({ key, label, tone });
  });

  it('is case-insensitive and trims', () => {
    expect(normalizePrinterState({ status: ' RUNNING ' }).key).toBe('printing');
  });

  it('missing status → Offline', () => {
    expect(normalizePrinterState({}).key).toBe('offline');
    expect(normalizePrinterState({ status: null }).key).toBe('offline');
    expect(normalizePrinterState({ status: '' }).key).toBe('offline');
  });

  it('online_entity off wins over everything', () => {
    expect(normalizePrinterState({ status: 'running', online: 'off', error: 'on' })).toEqual({
      key: 'offline',
      label: 'Offline',
      tone: 'muted',
    });
  });

  it('error_entity on → Error (over the status)', () => {
    expect(normalizePrinterState({ status: 'running', online: 'on', error: 'on' })).toEqual({
      key: 'error',
      label: 'Error',
      tone: 'rose',
    });
    expect(normalizePrinterState({ status: 'idle', error: 'on' }).key).toBe('error');
  });

  it('online unknown / missing does not mean offline', () => {
    expect(normalizePrinterState({ status: 'running', online: null }).key).toBe('printing');
    expect(normalizePrinterState({ status: 'running', online: 'unavailable' }).key).toBe('printing');
  });

  it('returns fresh objects', () => {
    const a = normalizePrinterState({ status: 'idle' });
    a.label = 'x';
    expect(normalizePrinterState({ status: 'idle' }).label).toBe('Idle');
  });

  it('active states', () => {
    expect(['printing', 'preparing', 'paused', 'error'].every((k) => printerIsActive(k as never))).toBe(true);
    expect(['idle', 'offline', 'finished'].some((k) => printerIsActive(k as never))).toBe(false);
  });
});

describe('formatRemainingTime', () => {
  it('minutes ≥ 1 h: "1h 23m left" + local ETA', () => {
    const t = formatRemainingTime('83', NOW)!;
    expect(t.minutes).toBe(83);
    expect(t.left).toBe('1h 23m left');
    expect(t.eta).toMatch(/^6:23\sPM$/);
  });

  it('exact hours: "2h left"', () => {
    expect(formatRemainingTime('120', NOW)!.left).toBe('2h left');
    expect(formatRemainingTime(60, NOW)!.left).toBe('1h left');
  });

  it('< 1 h: "42m left"', () => {
    const t = formatRemainingTime('42', NOW)!;
    expect(t.left).toBe('42m left');
    expect(t.eta).toMatch(/^5:42\sPM$/);
  });

  it('rounds fractional minutes', () => {
    expect(formatRemainingTime('82.6', NOW)!.left).toBe('1h 23m left');
  });

  it('0, negative and rounding-to-0 → null (never "0m left")', () => {
    expect(formatRemainingTime('0', NOW)).toBeNull();
    expect(formatRemainingTime(0, NOW)).toBeNull();
    expect(formatRemainingTime('-5', NOW)).toBeNull();
    expect(formatRemainingTime('0.4', NOW)).toBeNull();
  });

  it('empty, unknown, unavailable, junk → null', () => {
    for (const v of [null, undefined, '', '  ', 'unknown', 'unavailable', 'soon', '12 minutes', '2026-01-15']) {
      expect(formatRemainingTime(v as string | null | undefined, NOW), String(v)).toBeNull();
    }
  });

  it('ISO timestamp: minutes from now', () => {
    const end = new Date(NOW + 95 * 60_000).toISOString();
    const t = formatRemainingTime(end, NOW)!;
    expect(t.minutes).toBe(95);
    expect(t.left).toBe('1h 35m left');
    expect(t.eta).toMatch(/^6:35\sPM$/);
    expect(formatRemainingTime('2026-01-15T22:42:00+00:00', NOW)!.left).toBe('42m left'); // 5:42 PM EST
  });

  it('timestamp in the past → null', () => {
    expect(formatRemainingTime(new Date(NOW - 60_000).toISOString(), NOW)).toBeNull();
    expect(formatRemainingTime(new Date(NOW).toISOString(), NOW)).toBeNull();
  });

  it('ETA on another day gets the weekday', () => {
    const t = formatRemainingTime(String(10 * 60), NOW)!; // 3:00 AM tomorrow (Friday)
    expect(t.left).toBe('10h left');
    expect(t.eta).toMatch(/^Fri 3:00\sAM$/);
  });

  it('formatDuration', () => {
    expect(formatDuration(5)).toBe('5m');
    expect(formatDuration(65)).toBe('1h 5m');
    expect(formatDuration(180)).toBe('3h');
  });
});

describe('printer helpers', () => {
  it('parseProgress clamps and rejects junk', () => {
    expect(parseProgress('47')).toBe(47);
    expect(parseProgress('47.6')).toBe(48);
    expect(parseProgress('140')).toBe(100);
    expect(parseProgress('-3')).toBe(0);
    expect(parseProgress('unknown')).toBeNull();
    expect(parseProgress(null)).toBeNull();
  });

  it('printerTask drops blanks and HA placeholders', () => {
    expect(printerTask(' part.3mf ')).toBe('part.3mf');
    expect(printerTask('')).toBeNull();
    expect(printerTask('unknown')).toBeNull();
    expect(printerTask(null)).toBeNull();
  });

  it('collects every configured entity for live updates', () => {
    const ids = printerEntityIds(demoConfig().printers!);
    expect(ids).toContain('sensor.printer_1_print_status');
    expect(ids).toContain('binary_sensor.printer_2_online');
    expect(ids).toHaveLength(12); // 6 entities × 2 printers, no image
  });

  it('thumbnail URL is relative and versioned; none without an image', () => {
    const id = (p: string) => p;
    expect(printerImageUrl({ index: 1, image: 'abc123' }, id)).toBe('api/printers/1/image?v=abc123');
    expect(printerImageUrl({ index: 1, image: null }, id)).toBeNull();
  });
});

const row = (over: Partial<PrinterStatus> = {}): PrinterStatus => ({
  index: 0,
  label: 'Printer 1',
  status: 'running',
  progress: '47',
  remaining: '83',
  task: 'desk_organizer_v2.3mf',
  online: 'on',
  error: 'off',
  image: null,
  ...over,
});
const render = (printers: PrinterStatus[], configured = printers.length) =>
  renderToStaticMarkup(<PrintersBody configured={configured} data={{ demo: false, printers }} now={NOW} resolve={(p) => p} />);

describe('PrintersWidget body', () => {
  it('no printers configured: placeholder', () => {
    const html = renderToStaticMarkup(<PrintersBody configured={0} data={null} now={NOW} />);
    expect(html).toContain('No printers configured');
    expect(html).not.toContain('<li');
  });

  it('printing row: chip, progress bar with %, time left + ETA, job name', () => {
    const html = render([row()]);
    expect(html).toContain('Printer 1');
    expect(html).toContain('data-state="printing"');
    expect(html).toContain('>Printing<');
    expect(html).toContain('bg-accent/20');
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="47"');
    expect(html).toContain('width:47%');
    expect(html).toContain('>47%<');
    expect(html).toMatch(/1h 23m left · 6:23\sPM/);
    expect(html).toContain('desk_organizer_v2.3mf');
    expect(html).not.toContain('<button');
  });

  it('idle row is compact: no progress bar, no time left, no job', () => {
    const html = render([row({ status: 'idle', progress: '0', remaining: '0', task: '' })]);
    expect(html).toContain('>Idle<');
    expect(html).toContain('bg-white/10 text-white/60');
    expect(html).not.toContain('progressbar');
    expect(html).not.toContain('left');
    expect(html).not.toContain('0%');
  });

  it('offline row is compact too, even with a stale job', () => {
    const html = render([row({ online: 'off' })]);
    expect(html).toContain('>Offline<');
    expect(html).not.toContain('progressbar');
    expect(html).not.toContain('desk_organizer');
  });

  it('paused: amber chip and the job', () => {
    const html = render([row({ status: 'pause' })]);
    expect(html).toContain('>Paused<');
    expect(html).toContain('bg-amber-400/15');
    expect(html).toContain('progressbar');
  });

  it('error with progress keeps the job; error without a job is compact', () => {
    expect(render([row({ error: 'on' })])).toContain('progressbar');
    const idleErr = render([row({ status: 'idle', error: 'on', progress: '0', remaining: '0', task: '' })]);
    expect(idleErr).toContain('>Error<');
    expect(idleErr).toContain('bg-rose-500/20');
    expect(idleErr).not.toContain('progressbar');
  });

  it('preparing with 0 minutes left hides the time (never "0m left")', () => {
    const html = render([row({ status: 'prepare', progress: '0', remaining: '0' })]);
    expect(html).toContain('>Preparing<');
    expect(html).not.toContain('0m left');
  });

  it('thumbnail when an image is available', () => {
    const html = render([row({ index: 3, image: 'v1' })]);
    expect(html).toMatch(/<img[^>]*src="api\/printers\/3\/image\?v=v1"/);
    expect(html).toContain('h-10 w-10');
    expect(render([row()])).not.toContain('<img');
  });

  it('demo fallback: Printer 1 printing, Printer 2 idle', () => {
    const html = renderToStaticMarkup(<PrintersBody configured={2} data={demoPrinters()} now={NOW} resolve={(p) => p} />);
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain('data-state="printing"');
    expect(html).toContain('data-state="idle"');
    expect(html.match(/progressbar/g)).toHaveLength(1);
  });
});

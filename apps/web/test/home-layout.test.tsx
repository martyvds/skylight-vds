import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { demoConfig, demoHomeInfo } from '../src/lib/demo';
import { LockController } from '../src/lib/lockControl';
import type { HomeInfoData, UiConfig } from '../src/lib/types';
import { DashboardView, dashboardSlots, rightColumnClasses } from '../src/views/DashboardView';
import { VIEWS } from '../src/views/registry';
import { HomeInfoBody, homeInfoLayout, HomeInfoWidget } from '../src/widgets/home-info';

const locks = (controls = false) => {
  const controller = new LockController({ call: async () => undefined }, controls);
  return { controller, state: controller.state };
};
const body = (data: HomeInfoData, controls = false) =>
  renderToStaticMarkup(<HomeInfoBody data={data} locks={locks(controls)} controls={controls} />);

describe('Security card (HomeInfoWidget)', () => {
  it('is titled "Security" by default, home_info_title overrides, blank falls back', () => {
    const cfg = demoConfig();
    expect(renderToStaticMarkup(<HomeInfoWidget config={cfg} />)).toContain('>Security</h2>');
    expect(renderToStaticMarkup(<HomeInfoWidget config={{ ...cfg, home_info_title: 'House' }} />)).toContain('>House</h2>');
    expect(renderToStaticMarkup(<HomeInfoWidget config={{ ...cfg, home_info_title: '' }} />)).toContain('>Security</h2>');
    const { home_info_title: _drop, ...older } = cfg;
    expect(renderToStaticMarkup(<HomeInfoWidget config={older as UiConfig} />)).toContain('>Security</h2>');
    expect(renderToStaticMarkup(<HomeInfoWidget config={cfg} />)).not.toContain('>Home</h2>');
  });

  it('demo: 2 garage doors + 3 locks + Safety as 6 status-only full-width rows, no telemetry', () => {
    const html = body(demoHomeInfo());
    expect(html).toContain('data-layout="row"');
    expect(html).toContain('grid-cols-1');
    expect(html.match(/<li/g)).toHaveLength(6);
    for (const label of ['Main Garage', 'Small Garage', 'Front Door', 'Back Door', 'Garage Door', 'Safety', 'All clear']) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('<button');
    expect(html).not.toContain('grid-cols-4'); // telemetry strip
    // Rows share the column height under Weather (>= 44 px each).
    expect(html).toContain('auto-rows-[minmax(44px,1fr)]');
    expect(html).toContain('min-h-0 flex-1');
  });

  it('6 rows fit the left column under Weather at 1280×720', () => {
    // 720 - header 76 - main pb-3 12 = 632 px for the columns.
    const column = 632;
    const weather = 252; // WeatherWidget at col-span-3, measured in headless Chrome
    const cardChrome = 32 + 24 + 12; // p-4 top+bottom, header, header margin
    const rows = 6 * 44 + 5 * 6; // min row height + gap-1.5
    expect(weather + 12 + cardChrome + rows).toBeLessThanOrEqual(column);
  });

  it('switches to the 2-column tile grid when there are more tiles than rows fit', () => {
    expect(homeInfoLayout(6, false)).toBe('row');
    expect(homeInfoLayout(7, false)).toBe('tile');
    expect(homeInfoLayout(4, true)).toBe('row');
    expect(homeInfoLayout(5, true)).toBe('tile');
    const d = demoHomeInfo();
    const extra = (i: number) => ({ entity_id: `binary_sensor.extra_${i}`, label: `Extra ${i}`, domain: 'binary_sensor', state: 'off', display: 'Closed', attention: false });
    const more: HomeInfoData = { ...d, items: [extra(1), extra(2)] };
    const html = body(more);
    expect(html).toContain('data-layout="tile"');
    expect(html).toContain('grid-cols-2');
  });

  it('with lock controls the lock rows are buttons', () => {
    const html = body(demoHomeInfo(), true);
    expect(html.match(/<button/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it('safety alert shows in the Safety row', () => {
    const d = demoHomeInfo();
    d.safety_sensors[0] = { ...d.safety_sensors[0]!, attention: true, display: 'Detected' };
    expect(body(d)).toContain('Smoke detected');
  });
});

describe('Home view layout', () => {
  const cfg = demoConfig();
  const html = renderToStaticMarkup(<DashboardView config={cfg} />);

  it('left: Weather then Security; right: To-do, Climate Control, Print Farm; no Home controls card', () => {
    const order = ['Weather', 'Security', 'To-do', 'Climate Control', 'Print Farm'].map((t) => {
      const i = html.indexOf(t);
      expect(i, t).toBeGreaterThan(-1);
      return i;
    });
    expect(order[0]).toBeLessThan(order[1]!);
    expect(order[2]).toBeLessThan(order[3]!);
    expect(order[3]).toBeLessThan(order[4]!);
    expect(html).not.toContain('Home controls');
    expect(html).not.toContain('Scenes');
  });

  it('Security fills the left column; To-do and Climate size to content, Print Farm takes the rest', () => {
    expect(html).toMatch(/<section class="glass [^"]*min-h-0 flex-1"[^>]*>\s*<header[^>]*><h2 class="card-title shrink-0">Security/);
    expect(html).toMatch(/<section class="glass [^"]*shrink-0"[^>]*>\s*<header[^>]*><h2 class="card-title shrink-0">To-do/);
    expect(html).toMatch(/<section class="glass [^"]*min-h-0 flex-initial"[^>]*>\s*<header[^>]*><h2 class="card-title shrink-0">Climate Control/);
    expect(html).toMatch(/<section class="glass [^"]*min-h-\[120px\] flex-auto"[^>]*>\s*<header[^>]*><h2 class="card-title shrink-0">Print Farm/);
  });

  it('To-do on Home is only the list buttons (no items, no sideways scroll)', () => {
    const todo = html.slice(html.indexOf('>To-do</h2>'), html.indexOf('>Climate Control</h2>'));
    expect(todo).not.toContain('role="checkbox"');
    expect(todo).not.toContain('scroll-x');
  });

  it('no climate_card: no Climate card at all, Print Farm gets the space', () => {
    const cfg2 = { ...cfg, climateCard: null };
    expect(dashboardSlots(cfg2).climate).toBe(false);
    const h = renderToStaticMarkup(<DashboardView config={cfg2} />);
    expect(h).not.toContain('Climate Control');
    expect(h).toMatch(/<section class="glass [^"]*min-h-\[120px\] flex-auto"[^>]*>\s*<header[^>]*><h2 class="card-title shrink-0">Print Farm/);
    const { climateCard: _drop, ...older } = cfg; // cached config from an older server
    expect(renderToStaticMarkup(<DashboardView config={older as UiConfig} />)).not.toContain('Climate Control');
    expect(rightColumnClasses({ todos: false, climate: false }).printers).toBe('min-h-0 flex-1');
  });

  it('fits the right column at 1280x720: To-do (2 button rows), Climate (thermostat + 4 sensors), Print Farm (2 printers)', () => {
    // 720 - header 76 - main pb-3 12 = 632 px; measured in headless Chrome:
    // To-do 76-236, Climate 248-514, Print Farm 526-708 (4 demo lists, busy + idle printer).
    const column = 632;
    const dense = 12 + 12 + 24 + 8; // py-3 top+bottom, header, header mb-2
    const todo = dense + 2 * 48 + 6; // two wrapped rows of 48 px buttons
    const thermostat = 44 + 8 + 44; // temperature + stepper row, mode chips
    const sensors = 2 * 44 + 6; // 2 x 2 grid of 44 px cells
    const climate = dense + thermostat + 8 + sensors + 2; // + borders
    const printers = dense + 74 + 6 + 42; // busy row + idle row
    expect(todo + 12 + climate + 12 + printers).toBeLessThanOrEqual(column);
  });

  it('Print Farm shows even without printers (placeholder card)', () => {
    expect(dashboardSlots({ ...cfg, printers: [] }).printers).toBe(true);
    expect(renderToStaticMarkup(<DashboardView config={{ ...cfg, printers: [] }} />)).toContain('No printers configured');
  });

  it('the Controls tab is still there', () => {
    expect(VIEWS.some((v) => v.id === 'controls')).toBe(true);
  });
});

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TabRail } from '../src/components/TabRail';

describe('TabRail', () => {
  it('renders Settings as the last tab (after 3D), above the Dim button', () => {
    const html = renderToStaticMarkup(
      <TabRail value="settings" onChange={() => undefined} nightDim={false} nightDimConfigured onToggleNightDim={() => undefined} />,
    );
    const labels = [...html.matchAll(/role="tab" aria-selected="(true|false)" aria-label="([^"]+)"/g)].map((m) => m[2]);
    expect(labels).toEqual(['Home', 'Calendar', 'Chores', 'Cameras', 'Photos', 'Controls', '3D', 'Settings']);
    expect(html).toMatch(/aria-selected="true" aria-label="Settings"/);
    expect(html.indexOf('aria-label="Settings"')).toBeLessThan(html.indexOf('aria-label="Night dim"'));
    // every tab keeps a >= 48px touch target
    expect((html.match(/min-h-\[64px\]/g) ?? []).length).toBe(9);
  });
});

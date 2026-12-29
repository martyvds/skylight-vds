import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ count: 16 }));
vi.mock('../src/components/Screensaver', () => ({
  useScreensaver: () => ({
    data: {
      demo: true,
      source: 'demo',
      photos: Array.from({ length: state.count }, (_, i) => ({ id: 'demo' + i, w: 100, h: 100 })),
    },
    play: () => undefined,
  }),
}));

import { PhotosView } from '../src/views/PhotosView';
import type { ViewProps } from '../src/views/registry';

const props = {} as ViewProps;

describe('PhotosView initial render', () => {
  it.each([16, 60])('renders a real thumbnail source for every tile (%i photos) without an observer', (count) => {
    state.count = count;
    vi.stubGlobal('IntersectionObserver', undefined);
    vi.stubGlobal('document', { baseURI: 'http://dash.local/' });
    try {
      const html = renderToStaticMarkup(<PhotosView {...props} />);
      const imgs = html.match(/<img[^>]*>/g) ?? [];
      expect(imgs).toHaveLength(count);
      for (const img of imgs) {
        expect(img).toMatch(/src="[^"]*api\/screensaver\/photo\/demo\d+\?size=thumb"/);
        expect(img).toContain('decoding="async"');
      }
      if (count > 24) expect(imgs[24]).toContain('loading="lazy"');
      else expect(imgs.every((img) => img.includes('loading="eager"'))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

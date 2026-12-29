import { useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { NightDimOverlay, Screensaver } from './components/Overlays';
import { TabRail } from './components/TabRail';
import { CalendarFilterProvider } from './lib/calendarFilter';
import { demoConfig } from './lib/demo';
import { HelpersProvider, useHelpers } from './lib/helpers';
import type { UiConfig, ViewId } from './lib/types';
import { queryFlag } from './lib/url';
import { useResource } from './lib/useResource';
import { optionForView, toViewId, viewForOption, VIEWS } from './views/registry';

const VIEW_KEY = 'skylight-dashboard:view';

function queryView(): ViewId | null {
  return toViewId(new URLSearchParams(window.location.search).get('view'));
}

function initialView(fallback: ViewId): ViewId {
  const q = queryView();
  if (q) return q;
  try {
    const saved = toViewId(localStorage.getItem(VIEW_KEY));
    if (saved) return saved;
  } catch {
    /* ignore */
  }
  return toViewId(fallback) ?? 'home';
}

export function App() {
  const cfg = useResource<UiConfig>('api/config', { intervalMs: 5 * 60_000, fallback: demoConfig });
  const config = cfg.data;

  // perfMode: config value, overridable with ?perf=1 / ?perf=0.
  const perf = queryFlag('perf') ?? config?.perfMode ?? false;
  useEffect(() => {
    document.documentElement.classList.toggle('perf', perf);
  }, [perf]);

  useEffect(() => {
    if (config) document.title = config.title;
  }, [config]);

  if (!config) {
    return <div className="flex h-full items-center justify-center text-white/40">Loading…</div>;
  }
  return (
    <HelpersProvider config={config}>
      <CalendarFilterProvider>
        <Shell config={config} perf={perf} />
      </CalendarFilterProvider>
    </HelpersProvider>
  );
}

function Shell({ config, perf }: { config: UiConfig; perf: boolean }) {
  const helpers = useHelpers();
  const [view, setView] = useState<ViewId>(() => initialView(config.defaultView));

  const persist = (v: ViewId) => {
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {
      /* ignore */
    }
  };

  // Follow the HA active_view helper whenever it *changes* (not on every
  // refetch), so a local tap on a non-HA view like 3D isn't undone.
  const lastSeen = useRef<string | null | undefined>(undefined);
  const skipFirst = useRef(queryView() !== null); // ?view= wins on page load
  const helperView = helpers.values.active_view;
  useEffect(() => {
    if (helperView === lastSeen.current) return;
    const first = lastSeen.current === undefined;
    lastSeen.current = helperView;
    if (helperView === null) return;
    if (first && skipFirst.current) return;
    const v = viewForOption(helperView);
    if (v) {
      setView(v);
      persist(v);
    }
  }, [helperView]);

  const changeView = (v: ViewId) => {
    setView(v);
    persist(v);
    const option = optionForView(v);
    if (option && helpers.entities.active_view && option !== helperView) {
      lastSeen.current = option; // our own change; don't bounce on the echo
      void helpers.selectActiveView(option);
    }
  };

  const Active = (VIEWS.find((x) => x.id === view) ?? VIEWS[0]!).component;
  const dim = helpers.values.night_dim === true;

  return (
    <div className="flex h-full w-full">
      <TabRail
        value={view}
        onChange={changeView}
        nightDim={helpers.values.night_dim}
        nightDimConfigured={helpers.entities.night_dim !== null}
        onToggleNightDim={() => void helpers.toggleNightDim()}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header title={config.title} demo={config.demo} perfMode={perf} />
        <main className="min-h-0 flex-1 pb-3 pl-2 pr-3">
          <Active config={config} />
        </main>
      </div>
      <NightDimOverlay on={dim} />
      <Screensaver />
    </div>
  );
}

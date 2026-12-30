import { useEffect, useRef, useState } from 'react';
import { Header } from './components/Header';
import { NightDimOverlay } from './components/Overlays';
import { ScreensaverProvider } from './components/Screensaver';
import { TabRail } from './components/TabRail';
import { CalendarFilterProvider } from './lib/calendarFilter';
import { demoConfig } from './lib/demo';
import { HelpersProvider, useHelpers } from './lib/helpers';
import { NavigationProvider, nextRoute, type Route, type RouteState } from './lib/navigation';
import { PackageProvider } from './lib/package';
import { ScreenSettingsProvider } from './lib/screenSettings';
import type { UiConfig, ViewId } from './lib/types';
import { queryFlag } from './lib/url';
import { useResource } from './lib/useResource';
import { ViewSync } from './lib/viewSync';
import { toViewId, VIEWS } from './views/registry';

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
        <ScreenSettingsProvider config={config}>
          <PackageProvider config={config}>
            <ScreensaverProvider config={config}>
              <Shell config={config} perf={perf} />
            </ScreensaverProvider>
          </PackageProvider>
        </ScreenSettingsProvider>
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

  // Two-way sync with the HA active_view helper; rules in lib/viewSync.ts.
  // The first live helper value is only a baseline (the local view wins and
  // is written back); later changes switch tabs unless they're our own echo.
  const sync = useRef<ViewSync | null>(null);
  if (sync.current === null) {
    sync.current = new ViewSync({ enabled: helpers.entities.active_view !== null, initialView: view });
  }
  const helperView = helpers.values.active_view;
  const { live, selectActiveView } = helpers;
  useEffect(() => {
    const r = sync.current!.observe(helperView, live);
    if (r.switchTo) {
      setView(r.switchTo);
      setRoute(null);
      persist(r.switchTo);
    }
    if (r.write) void selectActiveView(r.write);
    // Deliberately keyed on the value only: selectActiveView changes identity
    // with every helper update and must not re-run the sync.
  }, [helperView, live]);

  // Route state of the latest in-app navigation (e.g. Home To-do button →
  // Chores with that list). Cleared by rail taps and helper-driven switches.
  const [route, setRoute] = useState<Route | null>(null);
  const lastNonce = useRef(0);

  const changeView = (v: ViewId) => {
    setView(v);
    persist(v);
    const option = sync.current!.select(v);
    if (option) void helpers.selectActiveView(option);
  };
  const tapTab = (v: ViewId) => {
    setRoute(null);
    changeView(v);
  };
  // Same path as a tab tap (so the active_view sync rules apply), plus route state.
  const navigate = (v: ViewId, state: RouteState = {}) => {
    const next = nextRoute(lastNonce.current, v, state);
    lastNonce.current = next.nonce;
    setRoute(next);
    changeView(v);
  };

  const Active = (VIEWS.find((x) => x.id === view) ?? VIEWS[0]!).component;
  const dim = helpers.values.night_dim === true;

  return (
    <div className="flex h-full w-full">
      <TabRail
        value={view}
        onChange={tapTab}
        nightDim={helpers.values.night_dim}
        nightDimConfigured={helpers.entities.night_dim !== null}
        onToggleNightDim={() => void helpers.toggleNightDim()}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header title={config.title} demo={config.demo} perfMode={perf} config={config} />
        <main className="min-h-0 flex-1 pb-3 pl-2 pr-3">
          <NavigationProvider value={{ navigate, route }}>
            <Active config={config} />
          </NavigationProvider>
        </main>
      </div>
      <NightDimOverlay on={dim} />
    </div>
  );
}

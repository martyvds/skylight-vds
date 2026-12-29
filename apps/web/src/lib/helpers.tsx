import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react';
import { api } from './api';
import { demoHelpers } from './demo';
import type { HelperValues, HelpersData, UiConfig } from './types';
import { useResource } from './useResource';

/**
 * Dashboard helpers (input_boolean / input_text / input_select in HA):
 * dinner tonight, family note, night dim, kiosk screensaver and the active
 * view. Values refetch whenever one of the helper entities changes on /ws.
 */
interface HelpersContextValue {
  values: HelperValues;
  entities: UiConfig['helpers'];
  /**
   * True once the helpers have been fetched from the BFF at least once in
   * this page load. Until then `values` are empty or a cached (possibly
   * stale) copy that must not drive view sync.
   */
  live: boolean;
  /** Toggle the night_dim input_boolean (optimistic). */
  toggleNightDim: () => Promise<void>;
  /**
   * Set the active_view input_select (optimistic). Always calls HA; the
   * caller (ViewSync) decides whether a write is needed. Resolves false on failure.
   */
  selectActiveView: (option: string) => Promise<boolean>;
}

const EMPTY: HelperValues = {
  dinner_tonight: null,
  family_note: null,
  night_dim: null,
  kiosk_screensaver: null,
  active_view: null,
};

const HelpersCtx = createContext<HelpersContextValue>({
  values: EMPTY,
  entities: { night_dim: null, kiosk_screensaver: null, dinner_tonight: null, family_note: null, active_view: null },
  live: false,
  toggleNightDim: async () => undefined,
  selectActiveView: async () => false,
});

export function HelpersProvider({ config, children }: { config: UiConfig; children: ReactNode }) {
  const entities = config.helpers;
  const ids = Object.values(entities).filter((x): x is string => typeof x === 'string');
  const r = useResource<HelpersData>('api/helpers', {
    intervalMs: 60_000,
    entities: ids,
    fallback: demoHelpers,
    enabled: ids.length > 0,
  });
  const values = ids.length > 0 && r.data ? r.data.helpers : EMPTY;
  const { mutate } = r;
  const everLive = useRef(false);
  if (r.status === 'live') everLive.current = true;
  const live = everLive.current;

  const setLocal = useCallback(
    (patch: Partial<HelperValues>) => mutate((d) => ({ ...d, helpers: { ...d.helpers, ...patch } })),
    [mutate],
  );

  const toggleNightDim = useCallback(async () => {
    const id = entities.night_dim;
    if (!id) return;
    const prev = values.night_dim;
    setLocal({ night_dim: !prev });
    try {
      await api.callService('input_boolean', 'toggle', id);
    } catch {
      setLocal({ night_dim: prev });
    }
  }, [entities.night_dim, values.night_dim, setLocal]);

  const selectActiveView = useCallback(
    async (option: string) => {
      const id = entities.active_view;
      if (!id || !config.activeViewOptions.includes(option)) return false;
      const prev = values.active_view;
      setLocal({ active_view: option });
      try {
        await api.callService('input_select', 'select_option', id, { option });
        return true;
      } catch {
        // Roll back only if nothing newer (another tap, a live value) replaced it.
        mutate((d) => (d.helpers.active_view === option ? { ...d, helpers: { ...d.helpers, active_view: prev } } : d));
        return false;
      }
    },
    [entities.active_view, config.activeViewOptions, values.active_view, setLocal, mutate],
  );

  const value = useMemo(
    () => ({ values, entities, live, toggleNightDim, selectActiveView }),
    [values, entities, live, toggleNightDim, selectActiveView],
  );
  return <HelpersCtx.Provider value={value}>{children}</HelpersCtx.Provider>;
}

export function useHelpers(): HelpersContextValue {
  return useContext(HelpersCtx);
}

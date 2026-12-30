import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLive } from './LiveContext';
import { currentScreen, DEFAULT_SCREEN, type ResolvedScreen } from './screen';
import type { SettingsData, SettingsMessage, UiConfig } from './types';
import { useResource } from './useResource';

/**
 * This browser's screen and its effective screensaver timing. The timing
 * comes from GET /api/settings?screen=<id> and is updated live by the
 * `settings` messages on /ws, so a change made in the Settings tab (on any
 * tablet) applies right away on the matching screen.
 */
interface ScreenSettingsValue {
  screen: ResolvedScreen;
  label: string;
  /** null = not loaded yet (use the add-on options). */
  timing: { intervalSeconds: number; idleMinutes: number } | null;
}

const Ctx = createContext<ScreenSettingsValue>({
  screen: { id: DEFAULT_SCREEN, requested: null, fellBack: false },
  label: 'Default',
  timing: null,
});

export function useScreenSettings(): ScreenSettingsValue {
  return useContext(Ctx);
}

export function ScreenSettingsProvider({ config, children }: { config: UiConfig; children: ReactNode }) {
  const ids = config.screens?.map((s) => s.id);
  const idsKey = ids ? ids.join(',') : '';
  const screen = useMemo(() => currentScreen(ids), [idsKey]);
  const r = useResource<SettingsData>(`api/settings?screen=${encodeURIComponent(screen.id)}`, { intervalMs: 10 * 60_000 });
  const { client } = useLive();
  const [msg, setMsg] = useState<SettingsMessage | null>(() => client?.getSettings(screen.id) ?? null);

  useEffect(() => {
    if (!client) return;
    setMsg(client.getSettings(screen.id));
    return client.onSettings((m) => {
      if (m.screen === screen.id) setMsg(m);
    });
  }, [client, screen.id]);

  const eff = r.data && r.data.screen === screen.id ? r.data.effective : null;
  const intervalSeconds = msg?.effective.screensaverIntervalSeconds ?? eff?.screensaverIntervalSeconds;
  const idleMinutes = msg?.effective.screensaverIdleMinutes ?? eff?.screensaverIdleMinutes;
  const timing =
    typeof intervalSeconds === 'number' && typeof idleMinutes === 'number' ? { intervalSeconds, idleMinutes } : null;
  const label = config.screens?.find((s) => s.id === screen.id)?.label ?? (screen.id === DEFAULT_SCREEN ? 'Default' : screen.id);

  const value = useMemo(
    () => ({ screen, label, timing }),
    [screen, label, timing?.intervalSeconds, timing?.idleMinutes],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

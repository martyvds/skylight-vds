import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { api } from './api';
import { useLive } from './LiveContext';
import type { PackageStatus, UiConfig } from './types';
import { useResource } from './useResource';

/**
 * "Package detected" pill state. The BFF evaluates the package entity
 * (apps/server/src/package.ts) and pushes changes over /ws; a tap dismisses
 * it for every screen (PUT /api/package/dismiss).
 */
interface PackageValue {
  active: boolean;
  detectedAt: string | null;
  dismiss: () => void;
}

const Ctx = createContext<PackageValue>({ active: false, detectedAt: null, dismiss: () => undefined });

export function usePackage(): PackageValue {
  return useContext(Ctx);
}

export function PackageProvider({ config, children }: { config: UiConfig; children: ReactNode }) {
  const enabled = config.packageConfigured === true;
  const r = useResource<PackageStatus>('api/package', { intervalMs: 5 * 60_000, enabled });
  const { mutate } = r;
  const { client } = useLive();
  const refresh = useRef(r.refresh);
  refresh.current = r.refresh;

  useEffect(() => {
    if (!client || !enabled) return;
    const seen = client.getPackage();
    if (seen) mutate(() => seen);
    return client.onPackage((st) => mutate(() => st));
  }, [client, enabled, mutate]);

  const dismiss = useCallback(() => {
    mutate((p) => ({ ...p, active: false, detectedAt: null }));
    api.put<PackageStatus>('api/package/dismiss', {}).then(
      (st) => mutate(() => st),
      () => refresh.current(),
    );
  }, [mutate]);

  const active = enabled && r.data?.active === true;
  const detectedAt = active ? (r.data?.detectedAt ?? null) : null;
  const value = useMemo(() => ({ active, detectedAt, dismiss }), [active, detectedAt, dismiss]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

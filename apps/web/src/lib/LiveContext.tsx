import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { LiveClient, type LiveStatus } from './live';

interface LiveContextValue {
  client: LiveClient | null;
  status: LiveStatus;
}

const LiveCtx = createContext<LiveContextValue>({ client: null, status: 'closed' });

export function LiveProvider({ children }: { children: ReactNode }) {
  const client = useMemo(() => new LiveClient(), []);
  const [status, setStatus] = useState<LiveStatus>(client.getStatus());

  useEffect(() => {
    const off = client.onStatus(setStatus);
    client.start();
    return () => {
      off();
      client.stop();
    };
  }, [client]);

  const value = useMemo(() => ({ client, status }), [client, status]);
  return <LiveCtx.Provider value={value}>{children}</LiveCtx.Provider>;
}

export function useLive(): LiveContextValue {
  return useContext(LiveCtx);
}

/**
 * Call `onChange` whenever one of `entityIds` changes in HA, and after every
 * (re)connect snapshot. Callers typically refetch their resource.
 */
export function useEntityChanges(entityIds: string[], onChange: () => void) {
  const { client } = useLive();
  const key = entityIds.join(',');
  const cbRef = useLatest(onChange);

  useEffect(() => {
    if (!client) return;
    const watched = new Set(key ? key.split(',') : []);
    let timer: number | undefined;
    const fire = () => {
      // Debounce bursts of state_changed events into one refetch.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => cbRef.current(), 250);
    };
    const offState = client.onState((id) => {
      if (watched.has(id)) fire();
    });
    const offSnap = client.onSnapshot((_states, seq) => {
      // The first snapshot arrives alongside the initial fetch; only refetch
      // after reconnects, when we may have missed events.
      if (seq > 1) fire();
    });
    return () => {
      window.clearTimeout(timer);
      offState();
      offSnap();
    };
  }, [client, key, cbRef]);
}

/**
 * Live `state` string of one streamed entity (null = no entity, not yet
 * known, or removed). Reads the client's cache first, so a view mounted
 * after the snapshot still gets the current value.
 */
export function useEntityState(entityId: string | null | undefined): string | null {
  const { client } = useLive();
  const id = entityId || null;
  const [value, setValue] = useState<string | null>(() => (client && id ? (client.getState(id)?.state ?? null) : null));
  useEffect(() => {
    if (!client || !id) {
      setValue(null);
      return;
    }
    setValue(client.getState(id)?.state ?? null);
    const offState = client.onState((changed, s) => {
      if (changed === id) setValue(s?.state ?? null);
    });
    const offSnap = client.onSnapshot((states) => setValue(states[id]?.state ?? null));
    return () => {
      offState();
      offSnap();
    };
  }, [client, id]);
  return value;
}

function useLatest<T>(value: T) {
  const [ref] = useState(() => ({ current: value }));
  ref.current = value;
  return ref;
}

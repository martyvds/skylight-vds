import { useEffect, useState } from 'react';

/**
 * Global "can we reach the BFF" signal derived from the outcome of the most
 * recent HTTP fetches. Combined with the WebSocket status in the header.
 */
let reachable = true;
const listeners = new Set<(ok: boolean) => void>();

export function reportFetch(ok: boolean) {
  if (ok === reachable) return;
  reachable = ok;
  listeners.forEach((l) => l(ok));
}

export function useBffReachable(): boolean {
  const [ok, setOk] = useState(reachable);
  useEffect(() => {
    listeners.add(setOk);
    setOk(reachable);
    return () => {
      listeners.delete(setOk);
    };
  }, []);
  return ok;
}

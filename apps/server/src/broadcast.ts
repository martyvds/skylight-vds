/**
 * Server → browser messages that are not HA state changes (settings,
 * package pill). The /ws proxy forwards every published message to every
 * connected browser; browsers filter by screen id themselves.
 */
export interface SettingsMessage {
  type: 'settings';
  screen: string;
  effective: {
    screensaverIntervalSeconds: number;
    screensaverIdleMinutes: number;
  };
  updatedAt: string | null;
}

export interface PackageMessage {
  type: 'package';
  configured: boolean;
  active: boolean;
  detectedAt: string | null;
  eventType: string | null;
}

export type BroadcastMessage = SettingsMessage | PackageMessage;

type Listener = (msg: BroadcastMessage) => void;

export class Broadcaster {
  private listeners = new Set<Listener>();

  publish(msg: BroadcastMessage): void {
    for (const l of this.listeners) {
      try {
        l(msg);
      } catch {
        /* a listener must not break the others */
      }
    }
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
}

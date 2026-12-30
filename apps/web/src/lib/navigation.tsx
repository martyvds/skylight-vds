import { createContext, useContext, type ReactNode } from 'react';
import type { ViewId } from './types';

/**
 * In-app navigation with per-visit route state (e.g. "open Chores with this
 * list selected"). Views are state, not URL paths (ingress), so this goes
 * through the same tab switch as a rail tap (App.tsx `changeView`) and so
 * follows the active_view sync rules in lib/viewSync.ts.
 */
export interface RouteState {
  /** Chores: the to-do list (entity id) to select. */
  todoList?: string;
}

/** Route state for one navigation. `nonce` changes on every navigate, so the same list can be picked again. */
export interface Route extends RouteState {
  view: ViewId;
  nonce: number;
}

export type Navigate = (view: ViewId, state?: RouteState) => void;

/**
 * The route for a new navigation. `lastNonce` is the highest nonce handed out
 * so far (never reset), so every navigation, even to the same view and list,
 * is a new one.
 */
export function nextRoute(lastNonce: number, view: ViewId, state: RouteState = {}): Route {
  return { ...state, view, nonce: lastNonce + 1 };
}

interface NavigationValue {
  navigate: Navigate;
  /** The latest navigate() target, or null (rail taps / helper switches clear it). */
  route: Route | null;
}

const NavCtx = createContext<NavigationValue>({ navigate: () => undefined, route: null });

export function NavigationProvider({ value, children }: { value: NavigationValue; children: ReactNode }) {
  return <NavCtx.Provider value={value}>{children}</NavCtx.Provider>;
}

export function useNavigation(): NavigationValue {
  return useContext(NavCtx);
}

/** Route state addressed to `view` (null when the latest navigation was for another view). */
export function useRoute(view: ViewId): Route | null {
  const { route } = useNavigation();
  return route && route.view === view ? route : null;
}

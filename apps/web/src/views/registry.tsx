import type { ReactNode } from 'react';
import {
  CalendarIcon,
  CameraIcon,
  CubeIcon,
  GearIcon,
  HomeIcon,
  ListCheckIcon,
  PhotoIcon,
  SlidersIcon,
} from '../components/Icons';
import type { UiConfig, ViewId } from '../lib/types';
import { CalendarView } from './CalendarView';
import { CamerasView } from './CamerasView';
import { ChoresView } from './ChoresView';
import { ControlsView } from './ControlsView';
import { DashboardView } from './DashboardView';
import { FloorplanView } from './FloorplanView';
import { PhotosView } from './PhotosView';
import { SettingsView } from './SettingsView';

export interface ViewProps {
  config: UiConfig;
}

export interface ViewDef {
  id: ViewId;
  label: string;
  /** Matching option of the HA active_view input_select (null = local-only view). */
  option: string | null;
  icon: (size: number) => ReactNode;
  component: (props: ViewProps) => ReactNode;
}

/** Slot registry: add a view here and it appears in the tab rail. */
export const VIEWS: ViewDef[] = [
  { id: 'home', label: 'Home', option: 'Home', icon: (s) => <HomeIcon size={s} />, component: DashboardView },
  { id: 'calendar', label: 'Calendar', option: 'Calendar', icon: (s) => <CalendarIcon size={s} />, component: CalendarView },
  { id: 'chores', label: 'Chores', option: 'Chores', icon: (s) => <ListCheckIcon size={s} />, component: ChoresView },
  { id: 'cameras', label: 'Cameras', option: 'Cameras', icon: (s) => <CameraIcon size={s} />, component: CamerasView },
  // Local-only like 3D: the active_view input_select has no Photos option.
  { id: 'photos', label: 'Photos', option: null, icon: (s) => <PhotoIcon size={s} />, component: PhotosView },
  { id: 'controls', label: 'Controls', option: 'Controls', icon: (s) => <SlidersIcon size={s} />, component: ControlsView },
  { id: 'floorplan', label: '3D', option: null, icon: (s) => <CubeIcon size={s} />, component: FloorplanView },
  // Local-only and always last: never written to the active_view helper.
  { id: 'settings', label: 'Settings', option: null, icon: (s) => <GearIcon size={s} />, component: SettingsView },
];

/** Accepts current ids plus the legacy `dashboard` alias. */
export function toViewId(v: unknown): ViewId | null {
  if (v === 'dashboard') return 'home';
  return VIEWS.some((x) => x.id === v) ? (v as ViewId) : null;
}

export function viewForOption(option: string | null | undefined): ViewId | null {
  if (!option) return null;
  const want = option.trim().toLowerCase();
  return VIEWS.find((v) => v.option !== null && v.option.toLowerCase() === want)?.id ?? null;
}

export function optionForView(id: ViewId): string | null {
  return VIEWS.find((v) => v.id === id)?.option ?? null;
}

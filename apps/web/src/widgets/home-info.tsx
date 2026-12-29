import { Card, Empty, Skeleton } from '../components/Card';
import { DoorIcon, GarageIcon, LockIcon, ShieldIcon, ThermoIcon } from '../components/Icons';
import { demoHomeInfo } from '../lib/demo';
import type { HomeInfoData, HomeInfoItem, UiConfig } from '../lib/types';
import { useResource } from '../lib/useResource';
import { LockError, LockTile, UnlockConfirm, useLockControls, type LockControls } from './locks';

export function homeInfoEntities(config: UiConfig): string[] {
  return [
    ...config.homeInfo,
    ...config.covers,
    ...config.locks,
    ...config.obstruction_sensors,
    ...config.telemetry_sensors,
    ...config.safety_sensors,
  ].map((e) => e.entity_id);
}

function ItemIcon({ item }: { item: HomeInfoItem }) {
  const cls = item.attention ? 'text-amber-300' : 'text-emerald-300/90';
  if (item.domain === 'lock') return <LockIcon size={18} open={item.state !== 'locked'} className={cls} />;
  if (item.domain === 'cover') return <GarageIcon size={18} className={cls} />;
  if (item.domain === 'sensor') return <ThermoIcon size={18} className="text-sky-200" />;
  return <DoorIcon size={18} className={cls} />;
}

type TileLayout = 'tile' | 'row';

/**
 * Up to 6 status tiles (4 with the telemetry strip) fit the Home view's
 * left column as full-width rows under Weather; more switch to a 2-column
 * grid of compact tiles.
 */
export function homeInfoLayout(tiles: number, telemetry: boolean): TileLayout {
  return tiles <= (telemetry ? 4 : 6) ? 'row' : 'tile';
}

function TileText({ label, value, valueClass, layout }: { label: string; value: string; valueClass: string; layout: TileLayout }) {
  if (layout === 'row') {
    return (
      <>
        <span className="min-w-0 flex-1 truncate text-[14px] text-white/80">{label}</span>
        <span className={`max-w-[60%] shrink-0 truncate text-[14px] font-semibold ${valueClass}`}>{value}</span>
      </>
    );
  }
  return (
    <span className="min-w-0 flex-1 leading-tight">
      <span className="block truncate text-[12px] text-white/55">{label}</span>
      <span className={`block truncate text-[14px] font-medium ${valueClass}`}>{value}</span>
    </span>
  );
}

const TILE = 'flex h-full min-h-[44px] min-w-0 items-center gap-2 rounded-xl px-2.5 py-1';

function StatusTile({ item, layout }: { item: HomeInfoItem; layout: TileLayout }) {
  return (
    <li className={`${TILE} ${item.attention ? 'bg-amber-400/10' : 'glass-chip'}`} title={`${item.label}: ${item.display}`}>
      <ItemIcon item={item} />
      <TileText label={item.label} value={item.display} valueClass={item.attention ? 'text-amber-200' : 'text-white/90'} layout={layout} />
    </li>
  );
}

function SafetyTile({ items, layout }: { items: HomeInfoItem[]; layout: TileLayout }) {
  const alerts = items.filter((i) => i.attention);
  const ok = alerts.length === 0;
  return (
    <li className={`${TILE} ${ok ? 'glass-chip' : 'bg-rose-500/15'}`} title={items.map((i) => `${i.label}: ${i.display}`).join('\n')}>
      <ShieldIcon size={18} className={ok ? 'text-emerald-300/90' : 'text-rose-300'} />
      <TileText
        label="Safety"
        value={ok ? 'All clear' : alerts.map((a) => `${a.label} ${a.display.toLowerCase()}`).join(', ')}
        valueClass={ok ? 'text-white/90' : 'text-rose-100'}
        layout={layout}
      />
    </li>
  );
}

export const DEFAULT_HOME_INFO_TITLE = 'Security';

/**
 * Security card (title: home_info_title): garage doors, locks (tappable
 * when locks_controls is on), safety summary, telemetry and any extra
 * status tiles. Who's home lives in the header; dinner tonight / family
 * note too.
 */
export function HomeInfoWidget({ config, className }: { config: UiConfig; className?: string }) {
  const r = useResource<HomeInfoData>('api/home-info', {
    intervalMs: 60_000,
    entities: homeInfoEntities(config),
    fallback: demoHomeInfo,
  });
  const controls = config.locksControls === true;
  const locks = useLockControls(r.data?.locks ?? [], controls, r.refresh);
  return (
    <Card title={config.home_info_title || DEFAULT_HOME_INFO_TITLE} className={className} status={r.status} updatedAt={r.updatedAt}>
      <HomeInfoBody data={r.data} locks={locks} controls={controls} />
      <UnlockConfirm locks={locks} />
    </Card>
  );
}

/** Card body (exported for tests). */
export function HomeInfoBody({ data: d, locks, controls }: { data: HomeInfoData | null; locks: LockControls; controls: boolean }) {
  if (!d) return <Skeleton lines={2} />;
  const lockItems = d.locks;
  const status: HomeInfoItem[] = [...d.garage.covers, ...d.garage.obstruction_sensors.filter((o) => o.attention), ...d.items];
  const tiles = status.length + lockItems.length + (d.safety_sensors.length > 0 ? 1 : 0);
  if (tiles + d.telemetry_sensors.length === 0) return <Empty>Nothing configured</Empty>;
  const layout = homeInfoLayout(tiles, d.telemetry_sensors.length > 0);
  return (
    <div className="scroll-y -mr-2 flex min-h-0 flex-1 flex-col gap-2 pr-2">
      {tiles > 0 && (
        <ul
          className={`grid min-h-0 flex-1 auto-rows-[minmax(44px,1fr)] gap-1.5 ${layout === 'row' ? 'grid-cols-1' : 'grid-cols-2'}`}
          data-layout={layout}
        >
          {d.garage.covers.map((item) => (
            <StatusTile key={item.entity_id} item={item} layout={layout} />
          ))}
          {lockItems.map((l) => (
            <LockTile
              key={l.entity_id}
              item={l}
              view={locks.controller.view(l)}
              onTap={controls ? () => locks.controller.tap(l) : undefined}
              layout={layout}
            />
          ))}
          {status.slice(d.garage.covers.length).map((item) => (
            <StatusTile key={item.entity_id} item={item} layout={layout} />
          ))}
          {d.safety_sensors.length > 0 && <SafetyTile items={d.safety_sensors} layout={layout} />}
        </ul>
      )}
      <LockError locks={locks} />
      {d.telemetry_sensors.length > 0 && (
        <ul className="grid shrink-0 grid-cols-4 gap-1.5">
          {d.telemetry_sensors.map((t) => (
            <li key={t.entity_id} className="glass-chip flex min-w-0 flex-col items-center justify-center px-1 py-1.5 text-center">
              <span className="max-w-full truncate text-[15px] font-semibold tabular-nums text-white">{t.display}</span>
              <span className="max-w-full truncate text-[11px] text-white/50">{t.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

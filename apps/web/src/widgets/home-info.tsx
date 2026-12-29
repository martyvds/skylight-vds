import { Card, Empty, Skeleton } from '../components/Card';
import { DoorIcon, GarageIcon, LockIcon, ShieldIcon, ThermoIcon } from '../components/Icons';
import { demoHomeInfo } from '../lib/demo';
import type { HomeInfoData, HomeInfoItem, UiConfig } from '../lib/types';
import { useResource } from '../lib/useResource';
import { LockError, LockTile, UnlockConfirm, useLockControls } from './locks';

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

function StatusTile({ item }: { item: HomeInfoItem }) {
  return (
    <li className={`flex min-h-[44px] min-w-0 items-center gap-2 rounded-xl px-2.5 py-1 ${item.attention ? 'bg-amber-400/10' : 'glass-chip'}`}>
      <ItemIcon item={item} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[12px] text-white/55">{item.label}</span>
        <span className={`block truncate text-[14px] font-medium ${item.attention ? 'text-amber-200' : 'text-white/90'}`}>{item.display}</span>
      </span>
    </li>
  );
}

function SafetyTile({ items }: { items: HomeInfoItem[] }) {
  const alerts = items.filter((i) => i.attention);
  const ok = alerts.length === 0;
  return (
    <li
      className={`flex min-h-[44px] min-w-0 items-center gap-2 rounded-xl px-2.5 py-1 ${ok ? 'glass-chip' : 'bg-rose-500/15'}`}
      title={items.map((i) => `${i.label}: ${i.display}`).join('\n')}
    >
      <ShieldIcon size={18} className={ok ? 'text-emerald-300/90' : 'text-rose-300'} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block truncate text-[12px] text-white/55">Safety</span>
        <span className={`block truncate text-[14px] font-medium ${ok ? 'text-white/90' : 'text-rose-100'}`}>
          {ok ? 'All clear' : alerts.map((a) => `${a.label} ${a.display.toLowerCase()}`).join(', ')}
        </span>
      </span>
    </li>
  );
}

/**
 * Home status card: garage, locks (tappable when locks_controls is on),
 * safety summary, telemetry and any extra status tiles. Who's home lives in
 * the header; dinner tonight / family note too.
 */
export function HomeInfoWidget({ config, className }: { config: UiConfig; className?: string }) {
  const r = useResource<HomeInfoData>('api/home-info', {
    intervalMs: 60_000,
    entities: homeInfoEntities(config),
    fallback: demoHomeInfo,
  });
  const d = r.data;
  const controls = config.locksControls === true;
  const lockItems = d?.locks ?? [];
  const locks = useLockControls(lockItems, controls, r.refresh);
  const status: HomeInfoItem[] = d
    ? [...d.garage.covers, ...d.garage.obstruction_sensors.filter((o) => o.attention), ...d.items]
    : [];
  const empty =
    d && status.length + lockItems.length + d.telemetry_sensors.length + d.safety_sensors.length === 0;

  return (
    <Card title="Home" className={className} status={r.status} updatedAt={r.updatedAt}>
      {!d ? (
        <Skeleton lines={2} />
      ) : empty ? (
        <Empty>Nothing configured</Empty>
      ) : (
        <div className="scroll-y -mr-2 flex min-h-0 flex-1 flex-col gap-2 pr-2">
          {(status.length > 0 || lockItems.length > 0 || d.safety_sensors.length > 0) && (
            <ul className="grid grid-cols-2 gap-1.5">
              {d.garage.covers.map((item) => (
                <StatusTile key={item.entity_id} item={item} />
              ))}
              {lockItems.map((l) => (
                <LockTile
                  key={l.entity_id}
                  item={l}
                  view={locks.controller.view(l)}
                  onTap={controls ? () => locks.controller.tap(l) : undefined}
                />
              ))}
              {status.slice(d.garage.covers.length).map((item) => (
                <StatusTile key={item.entity_id} item={item} />
              ))}
              {d.safety_sensors.length > 0 && <SafetyTile items={d.safety_sensors} />}
            </ul>
          )}
          <LockError locks={locks} />
          {d.telemetry_sensors.length > 0 && (
            <ul className="grid grid-cols-4 gap-1.5">
              {d.telemetry_sensors.map((t) => (
                <li key={t.entity_id} className="glass-chip flex min-w-0 flex-col items-center justify-center px-1 py-1.5 text-center">
                  <span className="max-w-full truncate text-[15px] font-semibold tabular-nums text-white">{t.display}</span>
                  <span className="max-w-full truncate text-[11px] text-white/50">{t.label}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <UnlockConfirm locks={locks} />
    </Card>
  );
}

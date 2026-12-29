import { useState } from 'react';
import { demoPersons } from '../lib/demo';
import type { PersonInfo, PersonsData, UiConfig } from '../lib/types';
import { apiUrl } from '../lib/url';
import { useResource } from '../lib/useResource';

/** Up to two initials from the full name (or the short label). */
export function initials(p: Pick<PersonInfo, 'label' | 'name'>): string {
  const words = (p.name || p.label).trim().split(/\s+/).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => w.charAt(0))
    .join('')
    .toUpperCase();
}

/** Relative avatar URL (works under the HA ingress prefix), or null for initials. */
export function pictureUrl(p: PersonInfo, resolve: (path: string) => string = apiUrl): string | null {
  if (!p.picture) return null;
  return resolve(`api/persons/${encodeURIComponent(p.entity_id)}/picture?v=${encodeURIComponent(p.picture)}`);
}

/** home (green), in a named zone (sky), away / unknown (neutral but readable). */
type Tone = 'home' | 'zone' | 'away';
export function presenceTone(p: PersonInfo): Tone {
  if (p.home) return 'home';
  if (p.available && p.state !== 'not_home') return 'zone';
  return 'away';
}
const STATUS_CLS: Record<Tone, string> = {
  home: 'text-emerald-300',
  zone: 'text-sky-200',
  away: 'text-slate-300',
};
const NAME_CLS: Record<Tone, string> = {
  home: 'text-white',
  zone: 'text-white/90',
  away: 'text-white/85',
};

function Avatar({ p, size, resolve }: { p: PersonInfo; size: number; resolve?: (path: string) => string }) {
  const [broken, setBroken] = useState(false);
  const url = broken ? null : pictureUrl(p, resolve);
  const away = !p.home;
  // The ring is drawn inside the box (ring-inset) so it never sticks out past the avatar.
  const ring = p.home ? 'ring-2 ring-inset ring-emerald-400' : 'ring-1 ring-inset ring-white/35';
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }}>
      <span
        className={`flex h-full w-full items-center justify-center overflow-hidden rounded-full ${
          p.home ? 'bg-emerald-400/20 text-emerald-50' : 'bg-white/10 text-white/80'
        } ${away ? 'opacity-80' : ''}`}
        style={{ fontSize: Math.round(size * 0.38) }}
      >
        {url ? (
          <img
            src={url}
            alt=""
            width={size}
            height={size}
            draggable={false}
            className={`h-full w-full object-cover ${away ? 'grayscale' : ''}`}
            onError={() => setBroken(true)}
          />
        ) : (
          <span className="font-semibold leading-none">{initials(p)}</span>
        )}
      </span>
      <span aria-hidden="true" className={`pointer-events-none absolute inset-0 rounded-full ${ring}`} />
      <span
        aria-hidden="true"
        className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-ink-900 ${
          p.home ? 'bg-emerald-400' : p.available === false ? 'bg-white/30' : 'bg-slate-300'
        }`}
      />
    </span>
  );
}

/** More than this many people collapse into a "+N" chip. */
export const MAX_SHOWN = 5;

/**
 * Who's home, for the title bar. Not interactive.
 * - 1–2 people: a row of avatar (36px) + name (15px) over place (13px).
 * - 3–5 people: stacked (avatar 30px over name 13px over place 12px), each
 *   item as wide as its name so ~8-character names and "Parent 1" fit whole.
 * Both layouts are at most 62px tall and sit inside the 76px header with a
 * vertical margin. Names only truncate past ~11 characters (full name stays
 * in the tooltip).
 */
export function PresenceList({ persons, resolve }: { persons: PersonInfo[]; resolve?: (path: string) => string }) {
  if (persons.length === 0) return null;
  const stacked = persons.length > 2;
  const shown = persons.slice(0, MAX_SHOWN);
  const extra = persons.length - shown.length;
  return (
    <ul
      className={`flex shrink-0 items-center ${stacked ? 'gap-2' : 'gap-5'}`}
      aria-label="Who's home"
      data-presence={persons.length}
      data-layout={stacked ? 'stacked' : 'row'}
    >
      {shown.map((p) => {
        const where = p.display;
        const tone = presenceTone(p);
        const title = `${p.name || p.label}: ${where}`;
        return stacked ? (
          <li
            key={p.entity_id}
            className="flex min-w-[56px] max-w-[88px] flex-col items-center"
            title={title}
            data-home={p.home}
            data-tone={tone}
          >
            <Avatar p={p} size={30} resolve={resolve} />
            <span className={`mt-[3px] max-w-full truncate text-[13px] font-semibold leading-[16px] ${NAME_CLS[tone]}`}>{p.label}</span>
            <span className={`max-w-full truncate text-[12px] font-medium leading-[14px] ${STATUS_CLS[tone]}`}>{where}</span>
          </li>
        ) : (
          <li key={p.entity_id} className="flex min-w-0 items-center gap-2.5" title={title} data-home={p.home} data-tone={tone}>
            <Avatar p={p} size={36} resolve={resolve} />
            <span className="min-w-0">
              <span className={`block max-w-[110px] truncate text-[15px] font-semibold leading-[19px] ${NAME_CLS[tone]}`}>{p.label}</span>
              <span className={`block max-w-[110px] truncate text-[13px] font-medium leading-[16px] ${STATUS_CLS[tone]}`}>{where}</span>
            </span>
          </li>
        );
      })}
      {extra > 0 && (
        <li
          className="flex h-8 items-center rounded-full bg-white/10 px-2.5 text-[13px] font-semibold text-white/85"
          title={persons.slice(MAX_SHOWN).map((p) => `${p.label}: ${p.display}`).join('\n')}
        >
          +{extra}
        </li>
      )}
    </ul>
  );
}

/** Header presence, refreshed when any configured person.* changes on /ws. */
export function Presence({ config }: { config: UiConfig }) {
  const ids = config.persons.map((p) => p.entity_id);
  const r = useResource<PersonsData>('api/persons', {
    intervalMs: 60_000,
    entities: ids,
    fallback: demoPersons,
    enabled: ids.length > 0,
  });
  if (ids.length === 0 || !r.data) return null;
  // Only configured people (a cached payload may predate a config change).
  const want = new Set(ids);
  return <PresenceList persons={r.data.persons.filter((p) => want.has(p.entity_id))} />;
}

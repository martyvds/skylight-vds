import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement> & { size?: number };

function Svg({ size = 24, children, ...rest }: P) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const GridIcon = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="3" width="7" height="9" rx="2" />
    <rect x="14" y="3" width="7" height="5" rx="2" />
    <rect x="14" y="12" width="7" height="9" rx="2" />
    <rect x="3" y="16" width="7" height="5" rx="2" />
  </Svg>
);

export const GearIcon = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </Svg>
);

export const PackageIcon = (p: P) => (
  <Svg {...p}>
    <path d="M21 8 12 3 3 8v8l9 5 9-5z" />
    <path d="m3 8 9 5 9-5M12 13v8M7.5 5.5l9 5" />
  </Svg>
);

export const CubeIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 2 3 7v10l9 5 9-5V7z" />
    <path d="m3 7 9 5 9-5M12 12v10" />
  </Svg>
);

export const BulbIcon = (p: P) => (
  <Svg {...p}>
    <path d="M9 18h6M10 21h4" />
    <path d="M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2V16h5v-.1c0-.8.4-1.5 1-2A6 6 0 0 0 12 3z" />
  </Svg>
);

export const SparkIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8" />
  </Svg>
);

export const ThermoIcon = (p: P) => (
  <Svg {...p}>
    <path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0z" />
  </Svg>
);

export const LockIcon = (p: P & { open?: boolean }) => {
  const { open, ...rest } = p;
  return (
    <Svg {...rest}>
      <rect x="4" y="11" width="16" height="10" rx="2" />
      <path d={open ? 'M8 11V7a4 4 0 0 1 7.8-1.2' : 'M8 11V7a4 4 0 0 1 8 0v4'} />
    </Svg>
  );
};

/** Lock with a warning mark (jammed). */
export const LockAlertIcon = (p: P) => (
  <Svg {...p}>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4M12 14.5v2.5M12 19.4v.1" />
  </Svg>
);

/** Lock with a slash (unavailable). */
export const LockOffIcon = (p: P) => (
  <Svg {...p}>
    <rect x="4" y="11" width="16" height="10" rx="2" />
    <path d="M8 11V7a4 4 0 0 1 8 0v4M3 3l18 18" />
  </Svg>
);

export const DoorIcon = (p: P) => (
  <Svg {...p}>
    <path d="M5 21V4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17M3 21h18" />
    <circle cx="15" cy="12" r="1" />
  </Svg>
);

export const CheckIcon = (p: P) => (
  <Svg {...p}>
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </Svg>
);

export const DropIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z" />
  </Svg>
);

export const WindIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3 8h11a3 3 0 1 0-3-3M3 16h15a3 3 0 1 1-3 3M3 12h8" />
  </Svg>
);

export const CameraIcon = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="6" width="13" height="12" rx="2" />
    <path d="m16 10 5-3v10l-5-3" />
  </Svg>
);

export const HomeIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3 11 12 4l9 7" />
    <path d="M5 10v10h5v-6h4v6h5V10" />
  </Svg>
);

export const CalendarIcon = (p: P) => (
  <Svg {...p}>
    <rect x="3" y="5" width="18" height="16" rx="2" />
    <path d="M3 10h18M8 3v4M16 3v4" />
  </Svg>
);

export const ListCheckIcon = (p: P) => (
  <Svg {...p}>
    <path d="m4 6 1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M11 6h9M11 12h9M11 18h9" />
  </Svg>
);

export const SlidersIcon = (p: P) => (
  <Svg {...p}>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </Svg>
);

export const MoonIcon = (p: P) => (
  <Svg {...p}>
    <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
  </Svg>
);

export const FanIcon = (p: P) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="1.6" />
    <path d="M12 10.4C11 7 11.5 3.5 14 3.5c2.6 0 2.2 4-2 6.9M13.6 12c3.4-1 6.9-.5 6.9 2 0 2.6-4 2.2-6.9-2M12 13.6c1 3.4.5 6.9-2 6.9-2.6 0-2.2-4 2-6.9M10.4 12C7 13 3.5 12.5 3.5 10c0-2.6 4-2.2 6.9 2" />
  </Svg>
);

export const SpeakerIcon = (p: P) => (
  <Svg {...p}>
    <rect x="6" y="3" width="12" height="18" rx="2" />
    <circle cx="12" cy="14" r="3" />
    <path d="M12 7h0" />
  </Svg>
);

export const GarageIcon = (p: P) => (
  <Svg {...p}>
    <path d="M3 21V9l9-5 9 5v12" />
    <path d="M7 21v-9h10v9M7 15h10M7 18h10" />
  </Svg>
);

export const PrinterIcon = (p: P) => (
  <Svg {...p}>
    <rect x="3.5" y="3" width="17" height="18" rx="2.5" />
    <path d="M3.5 8h17" />
    <path d="M9 8v4l3 2.5 3-2.5V8" />
    <path d="M7 18h10" />
  </Svg>
);

export const ShieldIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6z" />
    <path d="m9 12 2 2 4-4" />
  </Svg>
);

export const UtensilsIcon = (p: P) => (
  <Svg {...p}>
    <path d="M6 3v7a2 2 0 0 0 4 0V3M8 10v11M17 21V3c-2 1-3 4-3 7h3" />
  </Svg>
);

export const NoteIcon = (p: P) => (
  <Svg {...p}>
    <path d="M5 4h14v11l-5 5H5z" />
    <path d="M14 20v-5h5M9 9h6M9 13h3" />
  </Svg>
);

export const PlayIcon = (p: P) => (
  <Svg {...p}>
    <path d="M7 4.5v15l12-7.5z" />
  </Svg>
);

export const PauseIcon = (p: P) => (
  <Svg {...p}>
    <path d="M8 5v14M16 5v14" />
  </Svg>
);

export const PlusIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const MinusIcon = (p: P) => (
  <Svg {...p}>
    <path d="M5 12h14" />
  </Svg>
);

export const GaugeIcon = (p: P) => (
  <Svg {...p}>
    <path d="M4 18a8 8 0 1 1 16 0" />
    <path d="m12 18 4-6" />
  </Svg>
);

/** Weather glyph keyed on HA condition strings. Static, colored fills. */
export const EyeSlashIcon = (p: P) => (
  <Svg {...p}>
    <path d="M10.6 5.1A9.8 9.8 0 0 1 12 5c5 0 8.5 4.5 9.5 7a12 12 0 0 1-2.6 3.7M6.6 6.6A12.3 12.3 0 0 0 2.5 12c1 2.5 4.5 7 9.5 7a9.6 9.6 0 0 0 5.4-1.6" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" />
  </Svg>
);

export const ChevronLeftIcon = (p: P) => (
  <Svg {...p}>
    <path d="m15 5-7 7 7 7" />
  </Svg>
);

export const ChevronRightIcon = (p: P) => (
  <Svg {...p}>
    <path d="m9 5 7 7-7 7" />
  </Svg>
);

export const ChevronDownIcon = (p: P) => (
  <Svg {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const PhotoIcon = (p: P) => (
  <Svg {...p}>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <circle cx="9" cy="10" r="1.8" />
    <path d="m4 17.5 5-4.5 3.5 3 3-2.5 4.5 4" />
  </Svg>
);

export const CloseIcon = (p: P) => (
  <Svg {...p}>
    <path d="M6 6l12 12M18 6 6 18" />
  </Svg>
);

export const PinIcon = (p: P) => (
  <Svg {...p}>
    <path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0C18.5 15.4 12 21 12 21z" />
    <circle cx="12" cy="10" r="2.3" />
  </Svg>
);

export function WeatherIcon({ condition, size = 48 }: { condition: string; size?: number }) {
  const sun = (
    <g>
      <circle cx="24" cy="24" r="9" fill="#ffd36b" />
      <g stroke="#ffd36b" strokeWidth="2.5" strokeLinecap="round">
        {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
          <line key={a} x1="24" y1="7" x2="24" y2="10.5" transform={`rotate(${a} 24 24)`} />
        ))}
      </g>
    </g>
  );
  const cloud = (dx = 0, dy = 0, fill = '#cdd6f6') => (
    <path
      transform={`translate(${dx} ${dy})`}
      d="M15 36h20a7 7 0 0 0 0-14 10 10 0 0 0-19-2A7.5 7.5 0 0 0 15 36z"
      fill={fill}
    />
  );
  const drops = (color: string) => (
    <g stroke={color} strokeWidth="2.5" strokeLinecap="round">
      <line x1="18" y1="40" x2="16" y2="45" />
      <line x1="25" y1="40" x2="23" y2="45" />
      <line x1="32" y1="40" x2="30" y2="45" />
    </g>
  );
  let body;
  switch (condition) {
    case 'sunny':
      body = sun;
      break;
    case 'clear-night':
      body = <path d="M30 10a14 14 0 1 0 10 22A12 12 0 0 1 30 10z" fill="#c9d3ff" />;
      break;
    case 'partlycloudy':
      body = (
        <g>
          <g transform="translate(-6 -6) scale(0.85)">{sun}</g>
          {cloud(2, 2)}
        </g>
      );
      break;
    case 'rainy':
    case 'pouring':
      body = (
        <g>
          {cloud(0, -4, '#a9b5df')}
          {drops('#7cc4ff')}
        </g>
      );
      break;
    case 'snowy':
    case 'snowy-rainy':
      body = (
        <g>
          {cloud(0, -4, '#d9e2ff')}
          <g fill="#ffffff">
            <circle cx="17" cy="42" r="2" />
            <circle cx="24" cy="44" r="2" />
            <circle cx="31" cy="42" r="2" />
          </g>
        </g>
      );
      break;
    case 'lightning':
    case 'lightning-rainy':
      body = (
        <g>
          {cloud(0, -4, '#9aa6d0')}
          <path d="M25 33l-5 8h5l-3 7 8-10h-5l3-5z" fill="#ffd36b" />
        </g>
      );
      break;
    case 'fog':
      body = (
        <g stroke="#cdd6f6" strokeWidth="3" strokeLinecap="round">
          <line x1="10" y1="18" x2="38" y2="18" />
          <line x1="6" y1="25" x2="34" y2="25" />
          <line x1="12" y1="32" x2="40" y2="32" />
        </g>
      );
      break;
    default:
      body = cloud();
  }
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true">
      {body}
    </svg>
  );
}

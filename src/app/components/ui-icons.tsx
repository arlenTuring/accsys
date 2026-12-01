import type { SVGProps } from 'react';

export type IconProps = SVGProps<SVGSVGElement> & {
  active?: boolean;
};

const base = (className = 'h-4 w-4'): SVGProps<SVGSVGElement> => ({
  viewBox: '0 0 20 20',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  className,
});

export function NavRailIcon({
  name,
  active = false,
  className = 'h-5 w-5',
}: {
  name: 'ai' | 'project' | 'tasks' | 'approvals' | 'company' | 'finance' | 'admin' | 'tools';
  active?: boolean;
  className?: string;
}) {
  switch (name) {
    case 'ai':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <path
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.16 : 0}
            d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.2 3.4c-.5.4-1.8.05-1.8-.6V6.5Z"
          />
          <path d="M8.5 10h7M8.5 13h4.5" />
        </svg>
      );
    case 'project':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <path
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.16 : 0}
            d="M3.5 6.5A2 2 0 0 1 5.5 4.5h4.2l2 2.2h6.8a2 2 0 0 1 2 2v8.8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V6.5Z"
          />
          <path d="M9 13h6M12 10v6" />
        </svg>
      );
    case 'tasks':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <rect
            x="5"
            y="4"
            width="14"
            height="16"
            rx="2"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.16 : 0}
          />
          <path d="M9 4.5h6M9 12.2l2 2 4-4.2" />
        </svg>
      );
    case 'approvals':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <circle
            cx="12"
            cy="12"
            r="8.5"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.16 : 0}
          />
          <path d="m8.8 12.2 2.2 2.2 4.4-4.6" />
        </svg>
      );
    case 'company':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <path
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.16 : 0}
            d="M5 20V5.5A1.5 1.5 0 0 1 6.5 4h11A1.5 1.5 0 0 1 19 5.5V20"
          />
          <path d="M3.5 20h17M9 8h2M13 8h2M9 11.5h2M13 11.5h2M10 20v-4.5h4V20" />
        </svg>
      );
    case 'finance':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <rect
            x="3.5"
            y="5"
            width="17"
            height="14"
            rx="2"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.16 : 0}
          />
          <path d="M12 8.5v7M9.8 10.2c0-.9.95-1.5 2.2-1.5s2.2.6 2.2 1.5-.9 1.4-2.2 1.7c-1.3.3-2.2.8-2.2 1.7s.95 1.5 2.2 1.5 2.2-.6 2.2-1.5" />
        </svg>
      );
    case 'admin':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <circle
            cx="12"
            cy="12"
            r="3.2"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.2 : 0}
          />
          <path d="M12 3.8v2.1M12 18.1v2.1M3.8 12h2.1M18.1 12h2.1M6.2 6.2l1.5 1.5M16.3 16.3l1.5 1.5M17.8 6.2l-1.5 1.5M7.7 16.3l-1.5 1.5" />
        </svg>
      );
    case 'tools':
      return (
        <svg {...base(className)} viewBox="0 0 24 24">
          <rect
            x="4"
            y="4"
            width="6.5"
            height="6.5"
            rx="1.5"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.18 : 0}
          />
          <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
          <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
          <rect
            x="13.5"
            y="13.5"
            width="6.5"
            height="6.5"
            rx="1.5"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.18 : 0}
          />
        </svg>
      );
  }
}

export function IconSearch({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <circle cx="9" cy="9" r="5.5" />
      <path d="m13.2 13.2 3.3 3.3" />
    </svg>
  );
}

export function IconGlobe({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <circle cx="10" cy="10" r="7.25" />
      <path d="M3 10h14M10 2.75c2 2.1 3 4.5 3 7.25s-1 5.15-3 7.25c-2-2.1-3-4.5-3-7.25s1-5.15 3-7.25Z" />
    </svg>
  );
}

export function IconLock({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="4.5" y="9" width="11" height="8" rx="1.5" />
      <path d="M7 9V6.5a3 3 0 0 1 6 0V9" />
    </svg>
  );
}

export function IconKey({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <circle cx="7.5" cy="10.5" r="3.5" />
      <path d="M10.5 10.5H17v2.5M14.2 10.5v2" />
    </svg>
  );
}

export function IconShield({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M10 2.75 16 5v4.6c0 4-2.5 6.6-6 7.9-3.5-1.3-6-3.9-6-7.9V5l6-2.25Z" />
      <path d="m7.8 10.1 1.6 1.6 3.1-3.2" />
    </svg>
  );
}

export function IconFolder({ open = false, className = 'h-4 w-4', ...rest }: IconProps & { open?: boolean }) {
  return (
    <svg {...base(className)} {...rest}>
      <path
        fill={open ? 'currentColor' : 'none'}
        fillOpacity={open ? 0.12 : 0}
        d="M2.75 5.75A1.5 1.5 0 0 1 4.25 4.25h3.6l1.6 1.8h6.3a1.5 1.5 0 0 1 1.5 1.5v6.7a1.5 1.5 0 0 1-1.5 1.5H4.25a1.5 1.5 0 0 1-1.5-1.5v-8.5Z"
      />
    </svg>
  );
}

export function IconFileDoc({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M5 3.25h6.8L15.5 7v9.75H5V3.25Z" />
      <path d="M11.5 3.25V7h3.75M7.5 10.25h5M7.5 13h3.5" />
    </svg>
  );
}

export function IconFileSheet({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="3.5" y="3.5" width="13" height="13" rx="1.5" />
      <path d="M3.5 8h13M3.5 12h13M8.5 8v8.5" />
    </svg>
  );
}

export function IconFileSlide({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="3" y="4" width="14" height="10" rx="1.5" />
      <path d="M10 14v3M7 17h6M7 9.5h6" />
    </svg>
  );
}

export function IconFileImage({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="3.25" y="3.75" width="13.5" height="12.5" rx="1.5" />
      <circle cx="7.5" cy="7.75" r="1.25" />
      <path d="m4 14.5 3.8-3.5 2.7 2.5 2.5-2 3.5 3" />
    </svg>
  );
}

export function IconBuilding({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M4.5 16.75V4.5A1.25 1.25 0 0 1 5.75 3.25h8.5A1.25 1.25 0 0 1 15.5 4.5v12.25M2.75 16.75h14.5M7.5 6.75h1.5M11 6.75h1.5M7.5 9.75h1.5M11 9.75h1.5M8.5 16.75v-3.5h3v3.5" />
    </svg>
  );
}

export function IconBriefcase({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="3" y="6" width="14" height="10.5" rx="1.5" />
      <path d="M7.25 6V4.5A1.25 1.25 0 0 1 8.5 3.25h3A1.25 1.25 0 0 1 12.75 4.5V6M3 10.25h14" />
    </svg>
  );
}

export function IconChart({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M3.5 16.25h13M6 13.5V9.5M10 13.5V5.5M14 13.5V7.5" />
    </svg>
  );
}

export function IconMail({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="3" y="4.75" width="14" height="10.5" rx="1.5" />
      <path d="m3.5 5.5 6.5 5 6.5-5" />
    </svg>
  );
}

export function IconUsers({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <circle cx="8" cy="7.25" r="2.5" />
      <path d="M3.5 15.75c0-2.2 2-3.75 4.5-3.75s4.5 1.55 4.5 3.75M13 5.25a2.25 2.25 0 0 1 0 4.25M14.25 12.25c1.5.45 2.5 1.65 2.5 3.5" />
    </svg>
  );
}

export function IconCheck({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="m4.25 10.25 3.5 3.5 8-8" />
    </svg>
  );
}

export function IconClose({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M5 5l10 10M15 5 5 15" />
    </svg>
  );
}

export function IconPlus({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M10 4v12M4 10h12" />
    </svg>
  );
}

export function IconRefresh({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M15.75 8.5A6 6 0 0 0 5.1 6.2L3.75 7.5M3.75 4.25V7.5H7M4.25 11.5a6 6 0 0 0 10.65 2.3l1.35-1.3M16.25 15.75V12.5H13" />
    </svg>
  );
}

export function IconAlert({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M10 6.75v3.75M10 13.25h.01M3.2 15.75h13.6a1 1 0 0 0 .87-1.5L10.87 3.25a1 1 0 0 0-1.74 0L2.33 14.25a1 1 0 0 0 .87 1.5Z" />
    </svg>
  );
}

export function IconMenu({ className = 'h-4 w-4', ...rest }: IconProps) {
  return (
    <svg {...base(className)} {...rest}>
      <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />
    </svg>
  );
}

export function IconSidebarCollapse({ collapsed = false, className = 'h-4 w-4', ...rest }: IconProps & { collapsed?: boolean }) {
  return (
    <svg {...base(className)} {...rest}>
      <rect x="3" y="3.5" width="14" height="13" rx="1.5" />
      <path d="M7.5 3.5v13" />
      {collapsed ? <path d="m10.5 8 2 2-2 2" /> : <path d="m12.5 8-2 2 2 2" />}
    </svg>
  );
}

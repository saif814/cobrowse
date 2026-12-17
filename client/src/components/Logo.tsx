import { Link } from 'react-router-dom';

// Two overlapping windows: one shared view. Uses currentColor so it works on light and dark.
export function LogoMark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="1.5" y="1.5" width="14" height="14" rx="1.5" stroke="currentColor" strokeWidth="1.8" />
      <rect x="8.5" y="8.5" width="14" height="14" rx="1.5" fill="currentColor" />
    </svg>
  );
}

export default function Logo({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="inline-flex items-center gap-2 text-[15px] font-semibold tracking-tight">
      <LogoMark />
      CoBrowse
    </Link>
  );
}
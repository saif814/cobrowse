import type { Participant } from '../lib/types';

export default function Participants({ list, youId }: { list: Participant[]; youId?: string }) {
  return (
    <ul className="divide-y divide-white/10">
      {list.map((p) => (
        <li key={p.id} className="flex items-center gap-3 py-2.5">
          <span className="grid h-6 w-6 shrink-0 place-items-center rounded-sm bg-white/10 font-mono text-[11px] font-medium text-white/70">
            {[...p.name][0]?.toUpperCase()}
          </span>
          <span className="min-w-0 flex-1 truncate text-[13px] text-white/90">
            {p.name}
            {p.id === youId && <span className="text-white/45"> (you)</span>}
          </span>
          {p.role === 'host' && (
            <span className="rounded-sm bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-emerald-300">
              Host
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
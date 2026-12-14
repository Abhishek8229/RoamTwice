'use client';

import clsx from 'clsx';
import { AlertOctagon, AlertTriangle, HelpCircle } from 'lucide-react';
import { RULES, type Issue } from '@roamtwice/domain';

const META = {
  hard: { icon: AlertOctagon, tone: 'border-risk/50 bg-risk/10', label: 'Conflict' },
  evidence: {
    icon: HelpCircle,
    tone: 'border-unknown/50 bg-unknown/10',
    label: 'Missing evidence',
  },
  soft: { icon: AlertTriangle, tone: 'border-warn/50 bg-warn/10', label: 'Preference' },
} as const;

export function IssueList({
  issues,
  onJump,
  onRepair,
}: {
  issues: readonly Issue[];
  onJump: (eventId: string) => void;
  onRepair?: () => void;
}) {
  if (!issues.length)
    return (
      <p className="rounded-xl bg-ok/10 p-3 text-sm text-[#9ff0d4]">
        No conflicts. Every connection, opening time and budget checks out.
      </p>
    );
  return (
    <ul className="space-y-2" aria-label="Plan issues">
      {issues.map((i) => {
        const m = META[i.severity];
        const Icon = m.icon;
        return (
          <li key={i.id} className={clsx('rounded-xl border p-3 text-sm', m.tone)}>
            <div className="flex items-start gap-2">
              <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{i.message}</p>
                <p className="mt-0.5 text-xs text-ink-300">
                  {m.label} · {RULES[i.ruleId].title} ·{' '}
                  <span className="font-mono">{i.ruleId}</span>
                  {i.required !== undefined &&
                    i.available !== undefined &&
                    i.unit === 'min' &&
                    ` · needs ${i.required} min, has ${i.available} min`}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {i.actions.map((a, k) =>
                    a.kind === 'jump' ? (
                      <button
                        key={k}
                        className="rounded-pill bg-white/10 px-3 py-1 text-xs font-semibold hover:bg-white/20"
                        onClick={() => onJump(a.eventId)}
                      >
                        Show stop
                      </button>
                    ) : a.kind === 'repair' && onRepair ? (
                      <button
                        key={k}
                        className="rounded-pill bg-ember px-3 py-1 text-xs font-semibold text-ink-950"
                        onClick={onRepair}
                      >
                        Find a repair
                      </button>
                    ) : null,
                  )}
                </div>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

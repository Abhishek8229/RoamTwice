'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { evaluate, findRepairs, type RepairCandidate, type RepairOutcome } from '@roamtwice/domain';
import { SAMPLE_TRIPS } from '@roamtwice/fixtures';
import { Badge, Button } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api } from '@/lib/api';
import { clock, inr } from '@/lib/format';
import { createSandbox } from '@/lib/sandbox';
import { Simulator } from './Simulator';
import { StressPreview } from './StressPreview';
import type { CandidateView, RepairView } from './WhatIf';

function cand(c: RepairCandidate | undefined): CandidateView | null {
  return c
    ? {
        leverIds: c.leverIds,
        labels: c.levers.map((l) => l.label),
        changes: c.changes,
        lostExperienceMin: c.lostExperienceMin,
        addedCostMinor: c.addedCostMinor,
        result: c.result,
      }
    : null;
}

export function toRepairView(o: RepairOutcome): RepairView {
  return {
    status: o.status,
    best: cand(o.best),
    alternative: cand(o.alternative),
    closest: cand(o.closest),
    relaxations: o.relaxations,
    evaluated: o.evaluated,
    excludedByLock: o.excludedByLock.map((l) => ({ id: l.id, label: l.label })),
  };
}

/** Guest sandbox: the whole loop runs in the browser with the deterministic engine. No account needed. */
export function SandboxSimulator({ sampleId }: { sampleId: string }) {
  const sample = SAMPLE_TRIPS[sampleId]!;
  const storageKey = `roamtwice-sandbox-${sampleId}`;
  const [store] = useState(() => createSandbox());
  const state = store();
  const router = useRouter();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw) store.getState().load(JSON.parse(raw));
    } catch {
      /* ignore corrupt storage */
    }
  }, [store, storageKey]);
  useEffect(() => {
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({ scenario: state.scenario, locks: state.locks, choices: state.choices }),
    );
  }, [state.scenario, state.locks, state.choices, storageKey]);

  const { plan, private: priv } = sample;
  const baseline = useMemo(() => evaluate(plan, priv), [plan, priv]);
  const disrupted = useMemo(
    () => evaluate(plan, priv, { scenario: state.scenario, locks: state.locks }),
    [plan, priv, state.scenario, state.locks],
  );
  const current = useMemo(
    () =>
      state.choices.length
        ? evaluate(plan, priv, {
            scenario: state.scenario,
            locks: state.locks,
            choices: state.choices,
          })
        : disrupted,
    [plan, priv, state, disrupted],
  );
  const repair = useMemo(
    () =>
      state.scenario.length
        ? toRepairView(findRepairs(plan, priv, { scenario: state.scenario, locks: state.locks }))
        : null,
    [plan, priv, state.scenario, state.locks],
  );
  const ceilings = Object.fromEntries(
    Object.entries(priv.budgets).map(([k, v]) => [k, v.amountMinor]),
  );

  const last = current.events.filter((e) => e.fixed).at(-1);
  const announce = `${current.feasible ? 'Plan is feasible.' : `${current.issues.filter((i) => i.severity === 'hard').length} conflicts.`} ${last ? `Station arrival ${clock(last.start - (last.slackMin ?? 0) * 60e3, plan.zone)}.` : ''} Each pays ${inr(current.travelers[current.participants[0]!]?.costMinor ?? 0)}.`;

  const startFromSample = async () => {
    setSaving(true);
    try {
      const r = await api<{ draftId: string; claimToken: string }>('/api/v1/guest-drafts', {
        method: 'POST',
        json: {
          document: plan,
          sandbox: { scenario: state.scenario, locks: state.locks, choices: state.choices },
        },
      });
      localStorage.setItem('roamtwice-claim', JSON.stringify(r));
      router.push(`/sign-up?claim=${r.draftId}`);
    } catch (err) {
      toast((err as Error).message, 'risk');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Simulator
      plan={plan}
      baseline={baseline}
      disrupted={disrupted}
      current={current}
      repair={repair}
      scenario={state.scenario}
      locks={state.locks}
      ceilings={ceilings}
      canUndo={state.past.length > 0}
      canRedo={state.future.length > 0}
      onSetPerturbation={state.setPerturbation}
      onToggleLock={state.toggleLock}
      onApply={(which) => {
        const c = repair?.[which];
        if (c) {
          state.applyChoices(c.leverIds);
          toast(`Applied in the sandbox: ${c.labels.join(', ')}`, 'ok', {
            label: 'Undo',
            run: () => store.getState().undo(),
          });
        }
      }}
      applyLabel="Apply in sandbox"
      canApply
      extraTabs={[
        {
          id: 'stress',
          label: 'Stress',
          content: (
            <StressPreview
              plan={plan}
              onReplay={(s) => {
                state.commit({ scenario: s, choices: [] });
                toast('Replaying an example failure in What if (the plan is unchanged).', 'info');
              }}
            />
          ),
        },
      ]}
      onUndo={state.undo}
      onRedo={state.redo}
      onReset={() => {
        state.reset();
        toast('Back to the original plan', 'info');
      }}
      initialView={{ center: sample.center, zoom: sample.zoom }}
      announce={announce}
      header={
        <div className="glass rounded-2xl p-3 shadow-float">
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="grid size-9 place-items-center rounded-full hover:bg-white/10"
              aria-label="Back to home"
            >
              <ArrowLeft className="size-4" />
            </Link>
            <div className="min-w-0 flex-1">
              <h1 className="truncate font-display text-lg font-semibold leading-tight">
                {plan.title.replace(' (sample)', '')}
              </h1>
              <p className="hidden truncate text-xs text-ink-300 sm:block">{sample.blurb}</p>
            </div>
            <Badge tone="sample">Sample</Badge>
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Button
              size="sm"
              variant="light"
              onClick={startFromSample}
              busy={saving}
              icon={<Sparkles className="size-4" />}
            >
              Use as my starting point
            </Button>
            <span className="hidden text-[11px] text-ink-400 sm:inline">
              Guest mode · nothing is booked
            </span>
          </div>
        </div>
      }
    />
  );
}

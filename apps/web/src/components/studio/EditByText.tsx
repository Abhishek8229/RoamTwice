'use client';

import { useState } from 'react';
import { Check, CircleHelp, MessageSquareText, X } from 'lucide-react';
import type { PlanCommand } from '@roamtwice/domain';
import { Field, inputClass } from '@/components/AppShell';
import { Badge, Button } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { clock, inr } from '@/lib/format';

interface Summary {
  feasible: boolean;
  hardIssues: number;
  tripEnd: number;
  myCostMinor: number | null;
  experienceMin: number;
}
interface Preview {
  baseRevision: number;
  commands: PlanCommand[];
  understood: string[];
  notUnderstood: { text: string; reason: string }[];
  changes: { collection: string; id: string; change: string; fields?: string[] }[];
  before: Summary;
  after: Summary;
  newConflicts: { ruleId: string; message: string }[];
}

/**
 * F01 conversational edits: describe a change, inspect exactly what would change (and what it
 * does to time, cost and conflicts), then apply it as one revision or discard it.
 */
export function EditByText({
  tripId,
  branchId,
  revision,
  zone,
  saving,
  onApply,
}: {
  tripId: string;
  branchId: string;
  revision: number;
  zone: string;
  saving: boolean;
  onApply: (c: PlanCommand[], msg: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);

  const run = async () => {
    setBusy(true);
    try {
      setPreview(
        await api<Preview>(`/api/v1/trips/${tripId}/branches/${branchId}/edits/preview`, {
          method: 'POST',
          json: { instruction: text, baseRevision: revision },
        }),
      );
    } catch (e) {
      if (e instanceof ApiError && e.code === 'stale_revision')
        toast('The plan changed while you were typing. Preview again to see the latest.', 'info');
      else toast((e as Error).message, 'risk');
    } finally {
      setBusy(false);
    }
  };

  const delta = (a: number, b: number, unit: string) => {
    const d = b - a;
    return d === 0 ? 'no change' : `${d > 0 ? '+' : ''}${d} ${unit}`;
  };

  return (
    <div className="space-y-3 text-sm">
      <form
        aria-label="Describe a change"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void run();
        }}
        className="space-y-2"
      >
        <Field
          id="ebt"
          label="Describe the change"
          hint="e.g. “skip the rooftop café, add 30 min to Hawa Mahal and start Sunday at 9am”"
        >
          <textarea
            id="ebt"
            className={`${inputClass} min-h-20 py-2`}
            value={text}
            maxLength={1000}
            onChange={(e) => {
              setText(e.target.value);
              setPreview(null);
            }}
          />
        </Field>
        <Button
          type="submit"
          variant="secondary"
          busy={busy}
          disabled={!text.trim()}
          icon={<MessageSquareText className="size-4" />}
        >
          Preview changes
        </Button>
      </form>

      {preview && (
        <section aria-label="Proposed changes" className="space-y-3 rounded-2xl bg-white/5 p-3">
          {preview.understood.length > 0 && (
            <ul className="space-y-1">
              {preview.understood.map((u) => (
                <li key={u} className="flex gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> {u}
                </li>
              ))}
            </ul>
          )}
          {preview.notUnderstood.length > 0 && (
            <ul className="space-y-1 text-warn">
              {preview.notUnderstood.map((n) => (
                <li key={n.text} className="flex gap-2">
                  <CircleHelp className="mt-0.5 size-4 shrink-0" aria-hidden />
                  <span>
                    Not changed: “{n.text}” — {n.reason}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {preview.commands.length > 0 && (
            <>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-ink-400">Trip ends</dt>
                  <dd>
                    {clock(preview.before.tripEnd, zone)} → {clock(preview.after.tripEnd, zone)}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-400">Your time at places</dt>
                  <dd>{delta(preview.before.experienceMin, preview.after.experienceMin, 'min')}</dd>
                </div>
                <div>
                  <dt className="text-ink-400">Your cost</dt>
                  <dd>
                    {preview.before.myCostMinor !== null && preview.after.myCostMinor !== null
                      ? `${inr(preview.before.myCostMinor)} → ${inr(preview.after.myCostMinor)}`
                      : 'unknown'}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-400">Conflicts</dt>
                  <dd>
                    {preview.before.hardIssues} → {preview.after.hardIssues}{' '}
                    {preview.after.feasible ? (
                      <Badge tone="ok">works</Badge>
                    ) : (
                      <Badge tone="risk">needs a fix</Badge>
                    )}
                  </dd>
                </div>
              </dl>
              {preview.newConflicts.length > 0 && (
                <ul className="space-y-1 text-xs text-[#ffb3a8]">
                  {preview.newConflicts.map((c) => (
                    <li key={c.message}>New: {c.message}</li>
                  ))}
                </ul>
              )}
              <p className="text-xs text-ink-400">
                {preview.changes.length} item(s) change:{' '}
                {preview.changes
                  .map((c) => `${c.change} ${c.collection.replace(/s$/, '')} ${c.id}`)
                  .join(', ')}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  busy={saving}
                  onClick={async () => {
                    const ok = await onApply(
                      preview.commands,
                      `Edit: ${text.trim().slice(0, 120)}`,
                    );
                    // On a conflict the studio reloads the latest plan; preview again against it.
                    setPreview(null);
                    if (ok) setText('');
                  }}
                >
                  Apply {preview.commands.length} change{preview.commands.length === 1 ? '' : 's'}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<X className="size-4" />}
                  onClick={() => setPreview(null)}
                >
                  Discard
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}

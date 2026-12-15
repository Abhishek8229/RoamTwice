'use client';

import { useState } from 'react';
import clsx from 'clsx';
import type { PlanCommand, PlanDocument } from '@roamtwice/domain';
import { AddStop } from './AddStop';
import { ImportBooking } from './ImportBooking';
import { EditByText } from './EditByText';

/** Add tab: a manual stop or an imported booking confirmation. */
export function AddPanel({
  tripId,
  branchId,
  revision,
  doc,
  saving,
  onAdd,
}: {
  tripId: string;
  branchId: string;
  revision: number;
  doc: PlanDocument;
  saving: boolean;
  onAdd: (c: PlanCommand[], msg: string) => Promise<boolean>;
}) {
  const [mode, setMode] = useState<'stop' | 'import' | 'text'>('stop');
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="What to add" className="flex rounded-pill bg-white/5 p-1">
        {(
          [
            ['stop', 'A stop'],
            ['import', 'Import a booking'],
            ['text', 'Describe a change'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={mode === id}
            onClick={() => setMode(id)}
            className={clsx(
              'tactile flex-1 rounded-pill px-3 py-1.5 text-sm font-semibold',
              mode === id ? 'bg-white text-ink-950' : 'text-ink-300 hover:text-white',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === 'text' ? (
        <EditByText
          tripId={tripId}
          branchId={branchId}
          revision={revision}
          zone={doc.zone}
          saving={saving}
          onApply={onAdd}
        />
      ) : mode === 'stop' ? (
        <AddStop doc={doc} saving={saving} onAdd={(c, m) => void onAdd(c, m)} />
      ) : (
        <ImportBooking
          tripId={tripId}
          doc={doc}
          saving={saving}
          onAdd={async (c, m) => {
            if (!(await onAdd(c, m))) throw new Error('not saved');
          }}
        />
      )}
    </div>
  );
}

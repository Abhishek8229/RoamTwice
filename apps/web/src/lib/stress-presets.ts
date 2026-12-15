import type { PlanDocument } from '@roamtwice/domain';
import { defaultShocks, type Shock } from '@roamtwice/simulation';

export type StressPreset = 'default' | 'late-start-90' | 'none';

/** Browser previews stay small; larger runs go to the server worker. */
export const PREVIEW_MAX_RUNS = 300;

export function shocksFor(doc: PlanDocument, preset: StressPreset): Shock[] {
  if (preset === 'none') return [];
  if (preset === 'late-start-90')
    return [
      {
        id: 'late-start-90',
        kind: 'day_delay',
        dayId: doc.days.at(-1)!.id,
        probability: 1,
        minutes: { type: 'fixed', value: 90 },
        source: 'preset',
      },
    ];
  return defaultShocks(doc);
}

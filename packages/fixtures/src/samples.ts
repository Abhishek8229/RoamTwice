import type { PlanDocument, PrivateInputs } from '@roamtwice/domain';
import { JAIPUR_PLAN, JAIPUR_PRIVATE } from './jaipur';
import { MOUNTAIN_PLAN, MOUNTAIN_PRIVATE } from './mountain';

export interface SampleTrip {
  readonly id: string;
  readonly plan: PlanDocument;
  readonly private: PrivateInputs;
  readonly blurb: string;
  readonly center: readonly [number, number];
  readonly zoom: number;
}

export const SAMPLE_TRIPS: Record<string, SampleTrip> = {
  jaipur: {
    id: 'jaipur',
    plan: JAIPUR_PLAN,
    private: JAIPUR_PRIVATE,
    blurb:
      'Five friends from Delhi, Agra and Jaipur meet for a weekend and must make the 18:30 train home.',
    center: [75.81, 26.93],
    zoom: 12.2,
  },
  rishikesh: {
    id: 'rishikesh',
    plan: MOUNTAIN_PLAN,
    private: MOUNTAIN_PRIVATE,
    blurb: 'A river weekend where rain can close rafting and the ridge walk.',
    center: [78.35, 30.13],
    zoom: 10.5,
  },
};

import { z } from 'zod';

/** Request/response schemas for /api/v1. See docs/API_SPEC.md for roles, errors and examples. */
const clock = z.string().regex(/^\d{2}:\d{2}$/);

export const PreferencesSchema = z
  .object({
    pace: z.enum(['relaxed', 'balanced', 'packed']).optional(),
    wakeTime: clock.optional(),
    maxWalkMinPerDay: z.number().int().min(10).max(600).optional(),
    maxContinuousSittingMin: z.number().int().min(30).max(1440).optional(),
    accommodation: z.enum(['hostel', 'budget', 'mid', 'premium']).optional(),
    adventure: z.number().int().min(0).max(3).optional(),
    restMinPerDay: z.number().int().min(0).max(600).optional(),
    meals: z.array(z.string().max(40)).max(10).optional(),
    avoidOvernight: z
      .array(z.enum(['bus', 'car', 'train', 'flight']))
      .max(4)
      .optional(),
    weights: z.record(z.string().max(40), z.number().min(0).max(5)).optional(),
  })
  .strict();
export type Preferences = z.infer<typeof PreferencesSchema>;

export const ProfilePatchSchema = z
  .object({
    preferences: PreferencesSchema.optional(),
    personalization: z.boolean().optional(),
    homeCurrency: z.string().length(3).optional(),
    units: z.enum(['metric', 'imperial']).optional(),
    reducedMotion: z.boolean().optional(),
    lowPower: z.boolean().optional(),
  })
  .strict();

export const CreateTripSchema = z.discriminatedUnion('source', [
  z.object({ source: z.literal('sample'), sampleId: z.string().min(1).max(40) }),
  z.object({
    source: z.literal('blank'),
    title: z.string().min(1).max(120),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    days: z.number().int().min(1).max(30),
    zone: z.string().min(3).max(64).default('Asia/Kolkata'),
    currency: z.string().length(3).default('INR'),
  }),
  z.object({ source: z.literal('document'), document: z.unknown() }),
]);

export const TripPatchSchema = z
  .object({
    title: z.string().min(1).max(120).optional(),
    archived: z.boolean().optional(),
    decisionRule: z.enum(['organizer_final', 'majority_then_organizer', 'unanimous']).optional(),
    /** Member who makes the final call (must be an owner or organizer); null = any organizer. */
    finalApproverMemberId: z.string().uuid().nullable().optional(),
  })
  .strict();

export const GuestDraftSchema = z.object({
  document: z.unknown(),
  sandbox: z.record(z.string(), z.unknown()).default({}),
});
export const ClaimDraftSchema = z.object({ claimToken: z.string().min(20).max(200) });

export const InviteCreateSchema = z.object({
  role: z.enum(['organizer', 'editor', 'viewer']).default('editor'),
  maxUses: z.number().int().min(1).max(50).default(1),
  expiresInHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .default(72),
});
export const InviteAcceptSchema = z.object({
  token: z.string().min(20).max(200),
  name: z.string().min(1).max(80).optional(),
});
export const MemberPatchSchema = z
  .object({
    role: z.enum(['organizer', 'editor', 'viewer']).optional(),
    attendance: z.enum(['pending', 'going', 'maybe', 'not_going']).optional(),
  })
  .strict();

export const PrivateInputSchema = z
  .object({
    budgetMinor: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
    currency: z.string().length(3).default('INR'),
    origin: z.string().max(200).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
    dietary: z.string().max(200).nullable().optional(),
    shareDietary: z.boolean().optional(),
    accessibility: z.string().max(500).nullable().optional(),
    shareAccessible: z.boolean().optional(),
  })
  .strict();

export const PerturbationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('participant.withdraw'), participantId: z.string().max(120) }),
  z.object({
    type: z.literal('day.delay'),
    dayId: z.string().max(120),
    minutes: z.number().int().min(-600).max(1440),
  }),
  z.object({
    type: z.literal('event.delay'),
    eventId: z.string().max(120),
    minutes: z.number().int().min(0).max(1440),
  }),
  z.object({ type: z.literal('event.close'), eventId: z.string().max(120) }),
  z.object({
    type: z.literal('experience.add'),
    afterEventId: z.string().max(120),
    title: z.string().min(1).max(120),
    durationMin: z.number().int().min(5).max(720),
  }),
  z.object({
    type: z.literal('weather.rain'),
    dayId: z.string().max(120),
    slowdownPct: z.number().int().min(0).max(200).optional(),
  }),
  z.object({
    type: z.literal('budget.reduce'),
    participantId: z.string().max(120).optional(),
    amountMinor: z.number().int().min(0).max(100_000_000),
  }),
  z.object({ type: z.literal('charge.unavailable'), chargeId: z.string().max(120) }),
  z.object({
    type: z.literal('charge.increase'),
    chargeId: z.string().max(120),
    // Whole percents: fractional steps gave a paisa-level probe against private ceilings.
    pct: z.number().int().min(0).max(500),
  }),
  z.object({ type: z.literal('transport.missed'), eventId: z.string().max(120) }),
]);

export const CommandSchema = z.object({ type: z.string().min(1).max(40) }).passthrough();

export const CommitSchema = z.object({
  baseRevision: z.number().int().positive(),
  requestId: z.string().min(1).max(128).optional(),
  message: z.string().max(500).default(''),
  commands: z.array(CommandSchema).min(1).max(100),
});

export const ScenarioPreviewSchema = z.object({
  baseRevision: z.number().int().positive(),
  scenario: z.array(PerturbationSchema).max(20),
  locks: z.array(z.string().max(120)).max(100).default([]),
});

export const ScenarioApplySchema = z.object({
  previewId: z.string().min(1).max(64),
  candidate: z.enum(['best', 'alternative']),
  baseRevision: z.number().int().positive(),
  requestId: z.string().min(1).max(128).optional(),
});

export const BranchCreateSchema = z.object({
  name: z.string().min(1).max(60),
  fromRevisionId: z.string().uuid().optional(),
  kind: z.enum(['alternative', 'scenario']).default('alternative'),
});
export const RestoreSchema = z.object({
  revisionId: z.string().uuid(),
  baseRevision: z.number().int().positive(),
  requestId: z.string().max(128).optional(),
});
export const MergeSchema = z.object({
  sourceBranchId: z.string().uuid(),
  targetBranchId: z.string().uuid(),
  baseRevision: z.number().int().positive().optional(),
  resolutions: z.record(z.string().max(200), z.enum(['ours', 'theirs', 'base'])).default({}),
  requestId: z.string().max(128).optional(),
});

export const VoteSchema = z.object({
  subjectType: z.enum(['branch', 'destination', 'proposal']),
  subjectId: z.string().min(1).max(120),
  revisionId: z.string().uuid().optional(),
  value: z.number().int().min(-1).max(1),
});
export const ApprovalSchema = z.object({
  branchId: z.string().uuid(),
  revisionId: z.string().uuid(),
});
export const FinalizeSchema = z.object({
  branchId: z.string().uuid(),
  revisionId: z.string().uuid(),
  acknowledgeRisks: z.boolean().default(false),
});
export const CommentCreateSchema = z.object({
  body: z.string().min(1).max(4000),
  branchId: z.string().uuid().optional(),
  anchorEventId: z.string().max(120).optional(),
  /** `activity` and `destination` are proposals the group can vote on. */
  kind: z.enum(['comment', 'activity', 'destination']).default('comment'),
});

export const ExpenseCreateSchema = z.object({
  clientId: z.string().min(8).max(64),
  kind: z.enum(['payment', 'refund', 'settlement', 'adjustment']),
  currency: z.string().length(3),
  amountMinor: z.number().int().min(1).max(1_000_000_000),
  payerId: z.string().max(120),
  split: z
    .array(
      z.object({
        travelerId: z.string().max(120),
        weight: z.number().int().min(1).max(100).optional(),
      }),
    )
    .max(50)
    .default([]),
  toId: z.string().max(120).optional(),
  note: z.string().max(300).optional(),
  occurredAt: z.string().datetime(),
});

export const SyncCommandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('expense.add'),
    clientId: z.string().min(8).max(64),
    payload: ExpenseCreateSchema.omit({ clientId: true }),
  }),
  z.object({
    type: z.literal('actual.checkin'),
    clientId: z.string().min(8).max(64),
    payload: z.object({
      eventId: z.string().max(120),
      observedAt: z.string().datetime(),
      note: z.string().max(300).optional(),
    }),
  }),
  z.object({
    type: z.literal('actual.skip'),
    clientId: z.string().min(8).max(64),
    payload: z.object({
      eventId: z.string().max(120),
      observedAt: z.string().datetime(),
      note: z.string().max(300).optional(),
    }),
  }),
  z.object({
    type: z.literal('actual.delay'),
    clientId: z.string().min(8).max(64),
    payload: z.object({
      eventId: z.string().max(120).optional(),
      minutes: z.number().int().min(0).max(1440),
      observedAt: z.string().datetime(),
    }),
  }),
  z.object({
    type: z.literal('checklist.toggle'),
    clientId: z.string().min(8).max(64),
    payload: z.object({
      itemClientId: z.string().max(64),
      done: z.boolean(),
      label: z.string().max(200).optional(),
    }),
  }),
]);
export const SyncSchema = z.object({
  baseRevision: z.number().int().positive().optional(),
  commands: z.array(SyncCommandSchema).max(200),
});

export const StressRequestSchema = z.object({
  seed: z
    .number()
    .int()
    .min(0)
    .max(2 ** 31 - 1),
  runs: z.number().int().min(1).max(5000),
  repair: z.boolean().default(false),
  preset: z.enum(['default', 'late-start-90', 'none']).default('default'),
  baseRevision: z.number().int().positive(),
});

export const DiscoverSchema = z.object({
  prompt: z.string().max(2000).optional(),
  objective: z
    .enum([
      'most_shared_time',
      'lowest_group_cost',
      'lowest_max_personal',
      'least_fatigue',
      'fewest_transfers',
      'preference_match',
    ])
    .default('most_shared_time'),
  overrides: z
    .object({ travelerId: z.string(), returnDeadline: z.string().datetime() })
    .array()
    .max(10)
    .default([]),
  /** From the intake questions: everyone's latest local arrival time on their deadline day. */
  returnBy: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  /** From the intake questions: treat 'avoid overnight' preferences as hard rules. */
  avoidHard: z.boolean().optional(),
  /** From the intake questions: whether the per-person budget includes getting there and back. */
  budgetCovers: z.enum(['door_to_door', 'local_only']).optional(),
});

export const PublishSchema = z.object({
  revisionId: z.string().uuid(),
  include: z
    .object({
      costs: z.boolean().default(false),
      routes: z.boolean().default(true),
      notes: z.boolean().default(false),
    })
    .default({ costs: false, routes: true, notes: false }),
  region: z.string().min(2).max(60),
  interests: z.array(z.string().max(30)).max(8).default([]),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});
/** Forking a public plan: optionally move it to your own dates (the first day becomes `startDate`). */
export const ForkSchema = z
  .object({
    startDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((d) => {
        const t = Date.parse(`${d}T00:00:00Z`);
        return !Number.isNaN(t) && new Date(t).toISOString().startsWith(d);
      }, 'Not a real date')
      .optional(),
  })
  .strict();

export const ReportSchema = z.object({
  reason: z.enum(['spam', 'unsafe', 'privacy', 'copyright', 'other']),
  details: z.string().max(1000).optional(),
});

import {
  evaluate,
  explainCandidate,
  redactIssues,
  type EngineResult,
  type PlanDocument,
  type PrivateInputs,
  type RepairCandidate,
  type RepairOutcome,
} from '@roamtwice/domain';
import { privateInputsFor } from './privacy';

/**
 * View models of engine output. These are the only shapes that leave the server; private
 * budgets are used during computation but only the viewer's own ceiling can appear.
 */
export function resultView(r: EngineResult, viewerTravelerId: string | null, priv?: PrivateInputs) {
  const own = viewerTravelerId ? priv?.budgets[viewerTravelerId] : undefined;
  return {
    engineVersion: r.engineVersion,
    // inputHash is not sent: it covers private budgets, and an unkeyed hash of a small number
    // can be reversed by trying every value.
    feasible: r.feasible,
    complete: r.complete,
    participants: r.participants,
    withdrawn: r.withdrawn,
    events: r.events,
    travelers: r.travelers,
    lines: r.lines,
    issues: redactIssues(r.issues, viewerTravelerId),
    tripStart: r.tripStart,
    tripEnd: r.tripEnd,
    groupCostMinor: r.groupCostMinor,
    groupCostKnown: r.groupCostKnown,
    dayStarts: r.dayStarts,
    myBudget:
      own && viewerTravelerId
        ? {
            ceilingMinor: own.amountMinor,
            currency: own.currency,
            spentMinor: r.travelers[viewerTravelerId]?.costMinor ?? 0,
          }
        : null,
    budgetsProvided: priv ? Object.keys(priv.budgets).length : 0,
  };
}

export function evaluateFor(
  doc: PlanDocument,
  priv: PrivateInputs,
  viewerTravelerId: string | null,
  opts: Parameters<typeof evaluate>[2] = {},
) {
  // Freshness is checked against the current hour, so a value that expires shows up as stale.
  const asOf = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const applied = privateInputsFor(priv, viewerTravelerId);
  return resultView(evaluate(doc, applied, { asOf, ...opts }), viewerTravelerId, priv);
}

function candidateView(
  outcome: RepairOutcome,
  c: RepairCandidate | undefined,
  viewer: string | null,
  priv: PrivateInputs,
) {
  if (!c) return null;
  const ex = explainCandidate(outcome.disrupted, c);
  return {
    leverIds: c.leverIds,
    labels: c.levers.map((l) => l.label),
    changes: c.changes,
    lostExperienceMin: c.lostExperienceMin,
    addedCostMinor: c.addedCostMinor,
    perTravelerDeltaMinor: ex.perTravelerDeltaMinor,
    arrivalShiftMin: ex.arrivalShiftMin,
    result: resultView(c.result, viewer, priv),
  };
}

export function repairView(outcome: RepairOutcome, viewer: string | null, priv: PrivateInputs) {
  return {
    status: outcome.status,
    policyVersion: outcome.policyVersion,
    evaluated: outcome.evaluated,
    exhaustive: outcome.exhaustive,
    searchedBy: outcome.solver ?? 'engine',
    disrupted: resultView(outcome.disrupted, viewer, priv),
    best: candidateView(outcome, outcome.best, viewer, priv),
    alternative: candidateView(outcome, outcome.alternative, viewer, priv),
    closest: candidateView(outcome, outcome.closest, viewer, priv),
    relaxations: outcome.relaxations.map((r) =>
      r.private && !(viewer && r.ids?.includes(viewer))
        ? {
            kind: r.kind,
            message: 'Relaxing one traveler’s private budget would allow this plan.',
            private: true,
          }
        : r,
    ),
    excludedByLock: outcome.excludedByLock.map((l) => ({ id: l.id, label: l.label })),
    eligibleLevers: outcome.eligibleLevers.map((l) => ({ id: l.id, label: l.label, kind: l.kind })),
  };
}

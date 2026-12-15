/**
 * Group decision rules (F04). The trip owner picks a rule; this turns a vote tally into a visible
 * state, including ties and pending responses, so nobody has to guess whether something passed.
 * Votes are advisory under `organizer_final`: the final approver always makes the call.
 */
export type DecisionRule = 'organizer_final' | 'majority_then_organizer' | 'unanimous';

export interface VoteTally {
  readonly up: number;
  readonly down: number;
  readonly neutral: number;
}

export type DecisionState = 'accepted' | 'rejected' | 'tie' | 'pending' | 'approver_decides';

export interface DecisionStatus {
  readonly state: DecisionState;
  readonly pending: number;
  /** Plain-language explanation, e.g. "Tie 2–2. The final approver decides." */
  readonly text: string;
}

export const DECISION_RULE_LABEL: Record<DecisionRule, string> = {
  organizer_final: 'The final approver decides; votes are advisory',
  majority_then_organizer: 'Majority wins; ties go to the final approver',
  unanimous: 'Everyone who can vote must agree',
};

export function decisionStatus(
  rule: DecisionRule,
  tally: VoteTally,
  eligible: number,
): DecisionStatus {
  const cast = tally.up + tally.down + tally.neutral;
  const pending = Math.max(0, eligible - cast);
  const score = `${tally.up}–${tally.down}`;
  const waiting = pending ? ` ${pending} not voted yet.` : '';
  if (rule === 'unanimous') {
    if (tally.down > 0)
      return {
        state: 'rejected',
        pending,
        text: `${tally.down} against, so it cannot be unanimous.`,
      };
    if (eligible > 0 && tally.up === eligible)
      return { state: 'accepted', pending, text: `Everyone agreed (${tally.up}).` };
    return {
      state: 'pending',
      pending,
      text: `${tally.up} of ${eligible} in favour.${waiting}`,
    };
  }
  if (rule === 'majority_then_organizer') {
    const majority = Math.floor(eligible / 2) + 1;
    if (tally.up >= majority)
      return { state: 'accepted', pending, text: `Majority in favour (${score}).` };
    if (tally.down >= majority)
      return { state: 'rejected', pending, text: `Majority against (${score}).` };
    if (pending === 0 && tally.up === tally.down)
      return { state: 'tie', pending, text: `Tie ${score}. The final approver decides.` };
    if (pending === 0)
      return {
        state: 'approver_decides',
        pending,
        text: `No majority (${score}, ${tally.neutral} neutral). The final approver decides.`,
      };
    return { state: 'pending', pending, text: `${score} so far.${waiting}` };
  }
  // organizer_final: show the tally and ties, but the approver decides.
  if (cast > 0 && tally.up === tally.down)
    return {
      state: 'tie',
      pending,
      text: `Tie ${score}. The final approver decides.${waiting}`,
    };
  return {
    state: 'approver_decides',
    pending,
    text: `${score}, advisory. The final approver decides.${waiting}`,
  };
}

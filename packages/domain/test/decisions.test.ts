import { describe, expect, it } from 'vitest';
import { decisionStatus } from '../src';

describe('group decision rules (F04)', () => {
  it('unanimous: any objection rejects, everyone in favour accepts, otherwise pending', () => {
    expect(decisionStatus('unanimous', { up: 2, down: 1, neutral: 0 }, 3).state).toBe('rejected');
    expect(decisionStatus('unanimous', { up: 3, down: 0, neutral: 0 }, 3).state).toBe('accepted');
    const p = decisionStatus('unanimous', { up: 2, down: 0, neutral: 0 }, 3);
    expect(p).toEqual({
      state: 'pending',
      pending: 1,
      text: '2 of 3 in favour. 1 not voted yet.',
    });
  });

  it('majority: wins, losses, visible ties and no-majority hand-offs', () => {
    expect(decisionStatus('majority_then_organizer', { up: 3, down: 0, neutral: 0 }, 4).state).toBe(
      'accepted',
    );
    expect(decisionStatus('majority_then_organizer', { up: 0, down: 3, neutral: 0 }, 5).state).toBe(
      'rejected',
    );
    expect(decisionStatus('majority_then_organizer', { up: 2, down: 2, neutral: 0 }, 4)).toEqual({
      state: 'tie',
      pending: 0,
      text: 'Tie 2–2. The final approver decides.',
    });
    // A 2-2 split with someone still to vote is not a tie yet.
    expect(decisionStatus('majority_then_organizer', { up: 2, down: 2, neutral: 0 }, 5).state).toBe(
      'pending',
    );
    expect(decisionStatus('majority_then_organizer', { up: 1, down: 0, neutral: 2 }, 3).state).toBe(
      'approver_decides',
    );
  });

  it('organizer final: votes are advisory but ties are still shown', () => {
    expect(decisionStatus('organizer_final', { up: 1, down: 1, neutral: 0 }, 3).text).toBe(
      'Tie 1–1. The final approver decides. 1 not voted yet.',
    );
    expect(decisionStatus('organizer_final', { up: 3, down: 0, neutral: 0 }, 3).state).toBe(
      'approver_decides',
    );
    expect(decisionStatus('organizer_final', { up: 0, down: 0, neutral: 0 }, 2).pending).toBe(2);
  });
});

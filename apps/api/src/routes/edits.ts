import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { errors } from '@roamtwice/contracts';
import { evaluate, proposeEdits, redactIssues, type EngineResult } from '@roamtwice/domain';
import { requireUser, type AppDeps, accountLimit } from '../context';
import { requireMember } from '../lib/access';
import { parse } from '../lib/http';
import { loadPrivateInputs, privateInputsFor } from '../services/privacy';
import { headOf } from '../services/revisions';

const PreviewSchema = z
  .object({ instruction: z.string().min(2).max(1000), baseRevision: z.number().int().min(1) })
  .strict();

const summary = (r: EngineResult, viewer: string) => ({
  feasible: r.feasible,
  hardIssues: r.issues.filter((i) => i.severity === 'hard').length,
  tripEnd: r.tripEnd,
  myCostMinor: r.travelers[viewer]?.costMinor ?? null,
  experienceMin: r.events
    .filter((e) => e.experience && e.attendees.includes(viewer) && e.status === 'scheduled')
    .reduce((a, e) => a + e.durationMin, 0),
});

/**
 * Conversational edits (F01): preview what an instruction would change, as explicit commands and
 * a diff with before/after checks. Nothing is written; applying is a normal revision commit with
 * the returned commands and base revision, so a concurrent change is detected as a stale write.
 */
export function editRoutes(app: FastifyInstance, deps: AppDeps) {
  const { db } = deps;
  app.post(
    '/api/v1/trips/:tripId/branches/:branchId/edits/preview',
    { config: { rateLimit: accountLimit(deps, 60, '1 minute') } },
    async (req) => {
      const user = await requireUser(deps, req);
      const { tripId, branchId } = req.params as { tripId: string; branchId: string };
      const m = await requireMember(db, tripId, user.id, 'editor');
      const body = parse(PreviewSchema, req.body);
      const { head, doc } = await headOf(db, tripId, branchId);
      if (head.number !== body.baseRevision)
        throw errors.stale({ headRevision: head.number, headRevisionId: head.id, branchId });
      const p = proposeEdits(doc, body.instruction);
      const priv = privateInputsFor(await loadPrivateInputs(db, deps.cipher, tripId), m.travelerId);
      const before = evaluate(doc, priv);
      const after = p.commands.length ? evaluate(p.after, priv) : before;
      // Issue text is redacted for this viewer: other people's private ceilings never leak.
      const newHard = redactIssues(after.issues, m.travelerId)
        .filter((i) => i.severity === 'hard')
        .filter(
          (i) =>
            !redactIssues(before.issues, m.travelerId).some(
              (b) => b.ruleId === i.ruleId && b.message === i.message,
            ),
        )
        .map((i) => ({ ruleId: i.ruleId, message: i.message }));
      return {
        baseRevision: head.number,
        commands: p.commands,
        understood: p.understood,
        notUnderstood: p.notUnderstood,
        // Only plan-level, day and event changes are shown; private places never appear here.
        changes: p.changes.filter((c) => ['events', 'days', 'meta'].includes(c.collection)),
        before: summary(before, m.travelerId),
        after: summary(after, m.travelerId),
        newConflicts: newHard,
      };
    },
  );
}

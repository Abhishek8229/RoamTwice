import type { Charge, Day, Lever, Place, PlanDocument, PlanEvent, Traveler } from './plan';
import { allLevers } from './engine';
import type { Perturbation } from './plan';

/**
 * Plan edit commands. Every change to a saved plan is a list of commands applied to an
 * immutable document, producing a new revision. Commands reference stable entity IDs.
 */
export type PlanCommand =
  | { readonly type: 'plan.rename'; readonly title: string }
  | {
      readonly type: 'event.add';
      readonly event: PlanEvent;
      readonly beforeEventId?: string | null;
    }
  | {
      readonly type: 'event.update';
      readonly eventId: string;
      readonly patch: Partial<Omit<PlanEvent, 'id'>>;
    }
  | { readonly type: 'event.remove'; readonly eventId: string }
  | {
      readonly type: 'event.reorder';
      readonly eventId: string;
      readonly beforeEventId: string | null;
      readonly dayId?: string;
    }
  | { readonly type: 'charge.add'; readonly charge: Charge }
  | {
      readonly type: 'charge.update';
      readonly chargeId: string;
      readonly patch: Partial<Omit<Charge, 'id'>>;
    }
  | { readonly type: 'charge.remove'; readonly chargeId: string }
  | { readonly type: 'traveler.add'; readonly traveler: Traveler }
  | {
      readonly type: 'traveler.update';
      readonly travelerId: string;
      readonly patch: Partial<Omit<Traveler, 'id'>>;
    }
  | { readonly type: 'traveler.remove'; readonly travelerId: string }
  | { readonly type: 'place.add'; readonly place: Place }
  | {
      readonly type: 'place.update';
      readonly placeId: string;
      readonly patch: Partial<Omit<Place, 'id'>>;
    }
  | { readonly type: 'day.add'; readonly day: Day }
  | {
      readonly type: 'day.update';
      readonly dayId: string;
      readonly patch: Partial<Omit<Day, 'id'>>;
    }
  | { readonly type: 'lever.add'; readonly lever: Lever }
  | { readonly type: 'lever.remove'; readonly leverId: string }
  /** Turn selected repair levers into concrete edits (explicit, user-approved application). */
  | {
      readonly type: 'repair.apply';
      readonly leverIds: readonly string[];
      readonly scenario?: readonly Perturbation[];
    };

export class CommandError extends Error {
  constructor(
    message: string,
    readonly command: PlanCommand,
  ) {
    super(message);
    this.name = 'CommandError';
  }
}

function replaceById<T extends { id: string }>(
  list: readonly T[],
  id: string,
  f: (x: T) => T,
  cmd: PlanCommand,
): T[] {
  let found = false;
  const out = list.map((x) => {
    if (x.id !== id) return x;
    found = true;
    return f(x);
  });
  if (!found) throw new CommandError(`Unknown id ${id}`, cmd);
  return out;
}

function ensureAbsent(list: readonly { id: string }[], id: string, cmd: PlanCommand) {
  if (list.some((x) => x.id === id)) throw new CommandError(`Duplicate id ${id}`, cmd);
}

/** Remove an event from its dependency chain: successors inherit its predecessors. */
function unlink(events: PlanEvent[], eventId: string): PlanEvent[] {
  const target = events.find((e) => e.id === eventId);
  if (!target) return events;
  return events.map((e) =>
    e.after.includes(eventId)
      ? { ...e, after: [...new Set(e.after.flatMap((a) => (a === eventId ? target.after : [a])))] }
      : e,
  );
}

export function applyCommand(doc: PlanDocument, cmd: PlanCommand): PlanDocument {
  switch (cmd.type) {
    case 'plan.rename':
      return { ...doc, title: cmd.title };
    case 'event.add': {
      ensureAbsent(doc.events, cmd.event.id, cmd);
      let events = [...doc.events];
      let ev = cmd.event;
      if (cmd.beforeEventId) {
        const before = events.find((e) => e.id === cmd.beforeEventId);
        if (!before) throw new CommandError('Unknown insertion point', cmd);
        ev = { ...ev, after: before.after, dayId: before.dayId };
        events = events.map((e) => (e.id === before.id ? { ...e, after: [ev.id] } : e));
        const idx = events.findIndex((e) => e.id === before.id);
        events.splice(idx, 0, ev);
      } else {
        events.push(ev);
      }
      return { ...doc, events };
    }
    case 'event.update':
      return {
        ...doc,
        events: replaceById(
          doc.events,
          cmd.eventId,
          (e) => ({ ...e, ...cmd.patch, id: e.id }),
          cmd,
        ),
      };
    case 'event.remove': {
      if (!doc.events.some((e) => e.id === cmd.eventId))
        throw new CommandError(`Unknown id ${cmd.eventId}`, cmd);
      const events = unlink([...doc.events], cmd.eventId).filter((e) => e.id !== cmd.eventId);
      // Charges tied to the event go with it; levers that target it are dropped.
      return {
        ...doc,
        events,
        charges: doc.charges.filter((c) => c.eventId !== cmd.eventId),
        levers: doc.levers.filter((l) => !(l.kind !== 'charge.swap' && l.eventId === cmd.eventId)),
      };
    }
    case 'event.reorder': {
      const moving = doc.events.find((e) => e.id === cmd.eventId);
      if (!moving) throw new CommandError(`Unknown id ${cmd.eventId}`, cmd);
      if (cmd.beforeEventId === cmd.eventId) return doc;
      let events = unlink([...doc.events], cmd.eventId).filter((e) => e.id !== cmd.eventId);
      if (cmd.beforeEventId) {
        const before = events.find((e) => e.id === cmd.beforeEventId);
        if (!before) throw new CommandError('Unknown insertion point', cmd);
        const moved = { ...moving, after: before.after, dayId: before.dayId };
        events = events.map((e) => (e.id === before.id ? { ...e, after: [moved.id] } : e));
        const idx = events.findIndex((e) => e.id === before.id);
        events.splice(idx, 0, moved);
      } else {
        // Append to the end of the target day (default: the event's own day).
        const dayId = cmd.dayId ?? moving.dayId;
        const inDay = events.filter((e) => e.dayId === dayId);
        const tails = inDay.filter(
          (e) => !events.some((x) => x.after.includes(e.id) && x.dayId === dayId),
        );
        const tail = tails[tails.length - 1];
        const moved = { ...moving, dayId, after: tail ? [tail.id] : [] };
        const lastIdx = tail ? events.findIndex((e) => e.id === tail.id) : events.length - 1;
        // Successors of the tail in later days now follow the moved event.
        events = events.map((e) =>
          tail && e.dayId !== dayId && e.after.includes(tail.id)
            ? { ...e, after: e.after.map((a) => (a === tail.id ? moved.id : a)) }
            : e,
        );
        events.splice(lastIdx + 1, 0, moved);
      }
      return { ...doc, events };
    }
    case 'charge.add':
      ensureAbsent(doc.charges, cmd.charge.id, cmd);
      return { ...doc, charges: [...doc.charges, cmd.charge] };
    case 'charge.update':
      return {
        ...doc,
        charges: replaceById(
          doc.charges,
          cmd.chargeId,
          (c) => ({ ...c, ...cmd.patch, id: c.id }),
          cmd,
        ),
      };
    case 'charge.remove':
      if (!doc.charges.some((c) => c.id === cmd.chargeId))
        throw new CommandError(`Unknown id ${cmd.chargeId}`, cmd);
      return {
        ...doc,
        charges: doc.charges.filter((c) => c.id !== cmd.chargeId),
        levers: doc.levers.filter(
          (l) =>
            !(
              l.kind === 'charge.swap' &&
              (l.chargeId === cmd.chargeId || l.replacementChargeId === cmd.chargeId)
            ),
        ),
      };
    case 'traveler.add':
      ensureAbsent(doc.travelers, cmd.traveler.id, cmd);
      return { ...doc, travelers: [...doc.travelers, cmd.traveler] };
    case 'traveler.update':
      return {
        ...doc,
        travelers: replaceById(
          doc.travelers,
          cmd.travelerId,
          (t) => ({ ...t, ...cmd.patch, id: t.id }),
          cmd,
        ),
      };
    case 'traveler.remove':
      if (!doc.travelers.some((t) => t.id === cmd.travelerId))
        throw new CommandError(`Unknown id ${cmd.travelerId}`, cmd);
      return {
        ...doc,
        travelers: doc.travelers.filter((t) => t.id !== cmd.travelerId),
        events: doc.events.map((e) => ({
          ...e,
          attendees: e.attendees.filter((a) => a !== cmd.travelerId),
        })),
        charges: doc.charges.map((c) => ({
          ...c,
          beneficiaries: c.beneficiaries.filter((b) => b !== cmd.travelerId),
        })),
      };
    case 'place.add':
      ensureAbsent(doc.places, cmd.place.id, cmd);
      return { ...doc, places: [...doc.places, cmd.place] };
    case 'place.update':
      return {
        ...doc,
        places: replaceById(
          doc.places,
          cmd.placeId,
          (p) => ({ ...p, ...cmd.patch, id: p.id }),
          cmd,
        ),
      };
    case 'day.add':
      ensureAbsent(doc.days, cmd.day.id, cmd);
      return { ...doc, days: [...doc.days, cmd.day].sort((a, b) => a.date.localeCompare(b.date)) };
    case 'day.update':
      return {
        ...doc,
        days: replaceById(doc.days, cmd.dayId, (d) => ({ ...d, ...cmd.patch, id: d.id }), cmd),
      };
    case 'lever.add':
      ensureAbsent(doc.levers, cmd.lever.id, cmd);
      return { ...doc, levers: [...doc.levers, cmd.lever] };
    case 'lever.remove':
      return { ...doc, levers: doc.levers.filter((l) => l.id !== cmd.leverId) };
    case 'repair.apply': {
      const levers = new Map(allLevers(doc, cmd.scenario ?? []).map((l) => [l.id, l]));
      let next = doc;
      for (const id of cmd.leverIds) {
        const lever = levers.get(id);
        if (!lever) throw new CommandError(`Unknown repair ${id}`, cmd);
        if (lever.kind === 'event.skip')
          next = applyCommand(next, { type: 'event.remove', eventId: lever.eventId });
        else if (lever.kind === 'event.shorten') {
          const ev = next.events.find((e) => e.id === lever.eventId);
          if (!ev || ev.durationMin === null)
            throw new CommandError('Cannot shorten an event with unknown duration', cmd);
          next = applyCommand(next, {
            type: 'event.update',
            eventId: ev.id,
            patch: {
              durationMin: Math.max(ev.minDurationMin ?? 0, ev.durationMin - lever.minutes),
            },
          });
          next = { ...next, levers: next.levers.filter((l) => l.id !== lever.id) };
        } else {
          const replacement = next.charges.find((c) => c.id === lever.replacementChargeId);
          if (!replacement) throw new CommandError('Replacement no longer exists', cmd);
          next = {
            ...next,
            charges: next.charges
              .filter((c) => c.id !== lever.chargeId)
              .map((c) => (c.id === replacement.id ? { ...c, alternativeTo: undefined } : c)),
            levers: next.levers.filter(
              (l) => !(l.kind === 'charge.swap' && l.chargeId === lever.chargeId),
            ),
          };
        }
      }
      return next;
    }
  }
}

export function applyCommands(doc: PlanDocument, commands: readonly PlanCommand[]): PlanDocument {
  return commands.reduce(applyCommand, doc);
}

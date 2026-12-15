import { applyCommands, type PlanCommand } from './commands';
import { diffPlans, type EntityChange } from './merge';
import type { PlanDocument, PlanEvent } from './plan';

/**
 * Conversational edits (F01): turn a short instruction into explicit plan commands that the
 * traveler inspects as a diff and confirms. Deterministic and conservative: it only acts on
 * stops, days and travelers it can name unambiguously, and says what it did not understand.
 *
 * Supported phrasings (case-insensitive, several per message separated by "and", "," or "then"):
 *   skip / remove / drop / cancel <stop>
 *   add|extend <N> min|hours to|at <stop>        shorten <stop> by <N> min
 *   spend <N> min|hours at <stop>                 make <stop> <N> min
 *   move <stop> before|after <stop>
 *   start <day> at <HH:MM | 9am>                  <traveler> skips|won't join <stop>
 *   rename (the trip) to <title>
 */

export interface EditProposal {
  readonly commands: readonly PlanCommand[];
  /** One plain sentence per understood instruction, in order. */
  readonly understood: readonly string[];
  /** Fragments that could not be mapped to a safe edit, with the reason. */
  readonly notUnderstood: readonly { readonly text: string; readonly reason: string }[];
  readonly changes: readonly EntityChange[];
  readonly after: PlanDocument;
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const STOP = new Set(['the', 'a', 'an', 'at', 'to', 'of', 'visit', 'stop', 'please']);
const words = (s: string) =>
  norm(s)
    .split(' ')
    .filter((w) => w && !STOP.has(w));

/** Find exactly one event whose title matches the phrase; otherwise explain why not. */
function findEvent(doc: PlanDocument, phrase: string): { event?: PlanEvent; reason?: string } {
  const q = words(phrase);
  if (!q.length) return { reason: 'no stop named' };
  const scored = doc.events
    // Movements are only addressable when they are bookings (so removal can be refused clearly).
    .filter(
      (e) =>
        (e.kind !== 'transit' && e.kind !== 'transfer' && e.kind !== 'wait') ||
        !!e.fixedStart ||
        !!e.bookingId,
    )
    .map((e) => {
      const t = words(e.title);
      const hits = q.filter((w) => t.some((x) => x === w || (w.length > 3 && x.startsWith(w))));
      return { e, score: hits.length / q.length, exact: norm(e.title) === q.join(' ') };
    })
    .filter((x) => x.score >= 0.67)
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score);
  if (!scored.length) return { reason: `no stop called “${phrase.trim()}”` };
  const top = scored.filter((x) => x.score === scored[0]!.score && x.exact === scored[0]!.exact);
  if (top.length > 1)
    return {
      reason: `“${phrase.trim()}” matches ${top.length} stops (${top
        .slice(0, 3)
        .map((x) => x.e.title)
        .join(', ')}); name the day too`,
    };
  return { event: top[0]!.e };
}

function minutesOf(n: string, unit: string): number {
  const v = Number(n);
  return /^h/i.test(unit) ? Math.round(v * 60) : Math.round(v);
}

function clockOf(raw: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]?.toLowerCase() === 'pm' && h < 12) h += 12;
  if (m[3]?.toLowerCase() === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function findDay(doc: PlanDocument, phrase: string) {
  const p = norm(phrase);
  return doc.days.find(
    (d) =>
      norm(d.label).includes(p) ||
      norm(d.label).split(' ')[0] === p ||
      p === `day ${doc.days.indexOf(d) + 1}`,
  );
}

export function proposeEdits(doc: PlanDocument, instruction: string): EditProposal {
  const commands: PlanCommand[] = [];
  const understood: string[] = [];
  const notUnderstood: { text: string; reason: string }[] = [];
  const VERB =
    /^(?:skip|remove|drop|cancel|delete|add|extend|shorten|spend|make|move|start|rename)\b/i;
  const titles = doc.events.map((e) => norm(e.title)).filter((t) => t.includes(' and '));
  const parts: string[] = [];
  for (const raw of instruction
    .slice(0, 1000)
    .split(/\s*(?:,|;|\.\s|\band then\b|\bthen\b|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean)) {
    // "and" splits clauses, except inside a stop name ("Amber Fort and Palace") or when the
    // next words carry on the same clause without a verb of their own.
    const prev = parts.at(-1);
    const joined = prev ? `${prev} and ${raw}` : raw;
    if (prev && !VERB.test(raw) && titles.some((t) => norm(joined).includes(t)))
      parts[parts.length - 1] = joined;
    else parts.push(raw);
  }
  let working = doc;
  const push = (cmd: PlanCommand, text: string) => {
    commands.push(cmd);
    understood.push(text);
    working = applyCommands(working, [cmd]);
  };

  for (const part of parts) {
    let m: RegExpExecArray | null;
    if ((m = /^rename(?: the trip| plan)? to (.+)$/i.exec(part))) {
      const title = m[1]!.trim().slice(0, 120);
      push({ type: 'plan.rename', title }, `Rename the trip to “${title}”`);
      continue;
    }
    if ((m = /^start (.+?) at (.+)$/i.exec(part))) {
      const day = findDay(working, m[1]!);
      const time = clockOf(m[2]!);
      if (!day) notUnderstood.push({ text: part, reason: `no day called “${m[1]}”` });
      else if (!time) notUnderstood.push({ text: part, reason: `“${m[2]}” is not a time` });
      else
        push(
          { type: 'day.update', dayId: day.id, patch: { startTime: time } },
          `Start ${day.label} at ${time} (was ${day.startTime})`,
        );
      continue;
    }
    if ((m = /^(?:skip|remove|drop|cancel|delete)\s+(.+)$/i.exec(part))) {
      const f = findEvent(working, m[1]!);
      if (!f.event) notUnderstood.push({ text: part, reason: f.reason! });
      else if (f.event.fixedStart || f.event.bookingId)
        notUnderstood.push({
          text: part,
          reason: `“${f.event.title}” is a fixed booking; cancel it with the provider first, then remove it in Trip Studio`,
        });
      else push({ type: 'event.remove', eventId: f.event.id }, `Remove “${f.event.title}”`);
      continue;
    }
    if (
      (m =
        /^(?:add|extend(?: by)?)\s+(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)\s+(?:to|at|for)\s+(.+)$/i.exec(
          part,
        )) ||
      (m = /^extend\s+(.+?)\s+by\s+(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)$/i.exec(
        part,
      ))
    ) {
      const [n, unit, target] = /^extend\s+(.+?)\s+by/i.test(part)
        ? [m[2]!, m[3]!, m[1]!]
        : [m[1]!, m[2]!, m[3]!];
      const f = findEvent(working, target);
      const add = minutesOf(n, unit);
      if (!f.event) notUnderstood.push({ text: part, reason: f.reason! });
      else if (f.event.durationMin === null)
        notUnderstood.push({
          text: part,
          reason: `“${f.event.title}” has no known duration; set one first`,
        });
      else {
        const to = Math.min(1440, f.event.durationMin + add);
        push(
          { type: 'event.update', eventId: f.event.id, patch: { durationMin: to } },
          `Make “${f.event.title}” ${to} min (was ${f.event.durationMin})`,
        );
      }
      continue;
    }
    if (
      (m = /^shorten\s+(.+?)\s+by\s+(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)$/i.exec(
        part,
      ))
    ) {
      const f = findEvent(working, m[1]!);
      const cut = minutesOf(m[2]!, m[3]!);
      if (!f.event) notUnderstood.push({ text: part, reason: f.reason! });
      else if (f.event.durationMin === null)
        notUnderstood.push({ text: part, reason: `“${f.event.title}” has no known duration` });
      else {
        const floor = f.event.minDurationMin ?? 5;
        const to = Math.max(floor, f.event.durationMin - cut);
        push(
          { type: 'event.update', eventId: f.event.id, patch: { durationMin: to } },
          `Make “${f.event.title}” ${to} min (was ${f.event.durationMin}${to === floor && f.event.durationMin - cut < floor ? `; ${floor} min is the shortest allowed` : ''})`,
        );
      }
      continue;
    }
    if (
      (m =
        /^(?:spend|stay)\s+(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)\s+(?:at|in)\s+(.+)$/i.exec(
          part,
        )) ||
      (m = /^make\s+(.+?)\s+(\d+(?:\.\d+)?)\s*(min(?:ute)?s?|h(?:ou)?rs?|hours?)(?: long)?$/i.exec(
        part,
      ))
    ) {
      const isMake = /^make/i.test(part);
      const [n, unit, target] = isMake ? [m[2]!, m[3]!, m[1]!] : [m[1]!, m[2]!, m[3]!];
      const f = findEvent(working, target);
      const to = Math.min(1440, Math.max(5, minutesOf(n, unit)));
      if (!f.event) notUnderstood.push({ text: part, reason: f.reason! });
      else
        push(
          { type: 'event.update', eventId: f.event.id, patch: { durationMin: to } },
          `Make “${f.event.title}” ${to} min (was ${f.event.durationMin ?? 'unknown'})`,
        );
      continue;
    }
    if ((m = /^move\s+(.+?)\s+(before|after)\s+(.+)$/i.exec(part))) {
      const a = findEvent(working, m[1]!);
      const b = findEvent(working, m[3]!);
      if (!a.event || !b.event) notUnderstood.push({ text: part, reason: (a.reason ?? b.reason)! });
      else if (a.event.fixedStart)
        notUnderstood.push({
          text: part,
          reason: `“${a.event.title}” has a fixed time and cannot move`,
        });
      else {
        const before =
          m[2]!.toLowerCase() === 'before'
            ? b.event.id
            : (working.events.find(
                (e) => e.dayId === b.event!.dayId && e.after.includes(b.event!.id),
              )?.id ?? null);
        push(
          {
            type: 'event.reorder',
            eventId: a.event.id,
            beforeEventId: before,
            dayId: b.event.dayId,
          },
          `Move “${a.event.title}” ${m[2]!.toLowerCase()} “${b.event.title}”`,
        );
      }
      continue;
    }
    if (
      (m =
        /^(.+?)\s+(?:skips|will skip|won't join|wont join|will not join|is not joining|isn't joining)\s+(.+)$/i.exec(
          part,
        ))
    ) {
      const who = working.travelers.find(
        (t) => norm(t.name).split(' ')[0] === norm(m![1]!).split(' ')[0],
      );
      const f = findEvent(working, m[2]!);
      if (!who) notUnderstood.push({ text: part, reason: `no traveler called “${m[1]}”` });
      else if (!f.event) notUnderstood.push({ text: part, reason: f.reason! });
      else if (!f.event.attendees.includes(who.id))
        notUnderstood.push({
          text: part,
          reason: `${who.name} is not going to “${f.event.title}”`,
        });
      else
        push(
          {
            type: 'event.update',
            eventId: f.event.id,
            patch: { attendees: f.event.attendees.filter((x) => x !== who.id) },
          },
          `${who.name} skips “${f.event.title}”`,
        );
      continue;
    }
    notUnderstood.push({
      text: part,
      reason:
        'not a supported edit (try skip, add/shorten minutes, move before/after, start a day at, rename)',
    });
  }
  return { commands, understood, notUnderstood, changes: diffPlans(doc, working), after: working };
}

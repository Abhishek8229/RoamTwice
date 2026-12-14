# User flows

Each flow lists the happy path, then adverse and recovery branches. Routes refer to `apps/web/src/app`.

## Guest (no account) — `/` → `/play/jaipur`

1. Lands on the globe; drags to rotate; picks a destination from the keyboard-accessible list → camera flies there.
2. **Try a simulation** opens the Jaipur sample (labelled _Sample_). Playback starts on Sunday 10:00.
3. Plays / scrubs / follows a traveler; selects a stop in the itinerary → map and timeline jump to it.
4. **What if**: chooses "Ishaan cancels" and "Sunday starts 90 min late" → train block turns red, buffer bar vanishes, "missed by 30 min (station target 75 min)" appears on map, timeline and checks.
5. Sees _Smallest fix_ (skip café, ₹7,800 each, 17:30) and an _Alternative_; previews either on the map.
6. Locks the café → recommendation changes to cheaper stay + shorter shopping + shorter lunch (₹7,700, 45 min buffer).
7. Applies in the sandbox, undoes, resets. State survives refresh (session storage).
8. **Use as my starting point** → guest draft stored server-side (claim token kept in the browser) → sign-up → verification email → draft claimed once into a private trip, sandbox assumptions restored.

- Adverse: WebGL unavailable → 2D route map with the same clock; reduced motion → no camera flights or pulses; API down → sandbox still works, "starting point" shows an error toast and retry.
- Claim reused by another account → "already claimed" (410); expired after 7 days → 410 with a fresh-start path.

## Solo traveler

Sign up → verify → `/plan/new` with a prompt ("Solo trip to Rishikesh for a weekend, Rs 12k") → interpreted constraints with spans and the questions that change feasibility (dates, origin) → blank or sample-based trip → Trip Studio edits → validate → finalize → Travel Mode.

- Adverse: unsupported origin → coverage message and manual planning path; no AI key → deterministic parser (labelled) and the structured form.

## Organizer

Create trip → **Group** tab: create invite links (role, max uses, expiry) → watch "responded" indicators (values stay private) → compare destinations (`/discover`) with objective switcher → generate/branch options → vote → approve the exact revision → finalize (rule: organizer-final, majority, unanimous). Any later edit invalidates approvals and finalization must be re-confirmed.

- Adverse: stale approval → 409 with the new revision; hard conflicts at finalization → must repair or explicitly acknowledge.

## Participant

Open invite link → sign in/up → accept (single-use link consumed) → set private budget, dietary and access needs (optional sharing switches) → decline location sharing → propose a stop / comment / vote. Sees the group plan, their own cost breakdown and only "a traveler's budget is exceeded" for others.

- Revoked while online: socket receives `access.revoked`, UI returns to dashboard; next HTTP read returns 404.
- Revoked while offline: the device keeps its cached pack until reconnect; replay is rejected and the cache is purged.

## Viewer

Reads plan, playback and costs; edit/vote controls are hidden **and** rejected by the server (403).

## Moderator

`/moderation` (emails in `MODERATOR_EMAILS`): open reports → hide publication or dismiss; all actions audited.

## Cross-cutting

| Situation             | Behaviour                                                                                                              |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Concurrent edit       | Second writer gets `stale_revision` with head revision; UI offers _Review latest_ and re-applies the pending change    |
| Reconnect             | Client resubscribes with last seen `seq`; server replays missed outbox events or sends `resync.required`               |
| Privacy choices       | Location sharing is off by default, time-limited, with a visible stop control                                          |
| Rollback              | History → _Restore_ creates a new revision equal to the chosen one                                                     |
| Deletion              | Trip delete requires typing the title; account delete requires `DELETE`; downloaded copies are explained as unaffected |
| Cancellation of a job | Stress job cancel stops between chunks and keeps partial, labelled results                                             |

# Design system

Direction: **night-ink cartography with warm time accents.** The map is the hero; UI floats on
glass panels so geography keeps its depth. Warm colours (saffron → ember) mean _time and
movement_; mint means _OK_; red means _a hard conflict_; violet means _simulated/sample_.

## Tokens (`apps/web/src/app/globals.css`)

| Token                              | Value                                                                                | Use                                                        |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `ink-950/900/800/700/600`          | `#070b16 #0b1222 #121b31 #1b2744 #2a3a5e`                                            | Canvas, panels, controls                                   |
| `ink-400/300/200/100`              | `#6b7ba3 #9aa8c9 #c9d2e8 #e6ebf6`                                                    | Secondary → primary text on dark                           |
| `paper`, `paper-2`                 | `#fbfaf7 #f2efe8`                                                                    | Light surfaces, primary-on-dark buttons                    |
| `ember` / `saffron`                | `#ff6b4a` / `#ffc145`                                                                | Primary action, time, playhead                             |
| `mint` / `sky` / `violet`          | `#4ad6a7` / `#5aa9ff` / `#c38bff`                                                    | Road legs/OK, transit/info, simulated                      |
| `ok` / `warn` / `risk` / `unknown` | `#1f9d6b #c47f00 #d93d2b #7a6cff`                                                    | Status (always paired with text/icon)                      |
| Radius                             | card `1.25rem`, pill `999px`                                                         |                                                            |
| Motion                             | `--ease-spring cubic-bezier(.34,1.56,.64,1)`, `--ease-out cubic-bezier(.22,1,.36,1)` | Springs for presses; ease-out for schedule shifts (520 ms) |

Typography: **Bricolage Grotesque** (display, playful), **Inter** (UI, tabular numerals on), **JetBrains Mono** (clock, money). All OFL, self-hosted by `next/font`.

## Components

Buttons (primary/secondary/ghost/light/danger; ≥ 44 px targets, busy state), EvidenceChip (label + inspectable source/time/note),
Badge, Switch, Slider (Radix, keyboard-operable with `aria-valuetext`), Tabs, Toast with undo action, EmptyState, ErrorNote with correlation ID.
Simulation: HUD, Timeline (lanes per traveler, buffer blocks, playhead, slider semantics), Itinerary (list alternative to the map with lock toggles),
CostPanel (table + category totals + itemised), IssueList (rule ID, severity, jump/repair actions), WhatIf, FlatMap fallback.

## Map layers and camera

Order: ocean → land → coast glow → lakes/rivers → parks/water → paths/minor/major roads → 3D buildings (z ≥ 14) → cities → trip routes (casing, line, dashed overlay when approximate) → places → vehicles (fill-extrusion, oriented by heading, scaled to stay ~24 px) → traveler dots on a ring when co-located → labels.
Camera: globe → region → city transitions with `flyTo` (2.2–2.6 s), skipped entirely with reduced motion. Follow mode eases toward the traveler at ≤ 8 Hz and stops when the user drags. Recenter and fit-trip controls are always present; no scroll hijacking.
Day/night: sky colours interpolate from solar elevation at the scene time and map centre.

## Signature disruption response

When a scenario changes, timeline blocks slide (transform/width transition), the dashed buffer bar before a fixed departure shrinks and turns red, the endangered stop pulses on the timeline and turns red on the map and itinerary, and the issue text states the numbers. With motion off, the same states appear instantly and an `aria-live` summary announces them.

## States

Every surface covers loading (skeleton/“Loading map…”), empty (useful first action), partial data (unknown chips, known subtotal), validation (field issues), permission (404/403 copy), slow (spinners with cancel for jobs), retry (ErrorNote), offline (sync indicator, see Travel Mode).

## Accessibility rules

Visible focus ring (saffron on dark, ember on light); skip link; all map functions mirrored in lists; timeline is a slider with arrow/Shift/PageUp/Home/End/Space; status never conveyed by colour alone; `prefers-reduced-motion` honoured plus a manual toggle; low-power mode; 200 % zoom tested on the simulator at 1366×768.

## Reviewed examples

Screenshots in `docs/screens/` are captured by `apps/web/e2e/shots.mjs` at 1440×900 and 390×844 (landing, simulator baseline, simulator disrupted).

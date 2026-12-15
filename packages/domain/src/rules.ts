/**
 * Stable feasibility rule identifiers (F06). IDs never change meaning; new rules get new IDs.
 * `order` gives a stable display order within a severity.
 */
export const RULES = {
  'R-GRAPH-CYCLE': { order: 0, title: 'Circular dependency', category: 'structure' },
  'R-LOCK-VIOLATION': { order: 1, title: 'Protected item changed', category: 'structure' },
  'R-CONN-MISSED': { order: 10, title: 'Missed connection', category: 'time' },
  'R-CONN-BUFFER': { order: 11, title: 'Transfer buffer too short', category: 'time' },
  'R-RETURN-DEADLINE': { order: 12, title: 'Return deadline', category: 'time' },
  'R-TIME-LAST-ENTRY': { order: 13, title: 'After last entry', category: 'time' },
  'R-TIME-CLOSING': { order: 14, title: 'Closes before minimum visit', category: 'time' },
  'R-PLACE-CLOSED': { order: 15, title: 'Closed', category: 'time' },
  'R-WEATHER-BLOCKED': { order: 16, title: 'Not possible in this weather', category: 'weather' },
  'R-CAP-BEDS': { order: 20, title: 'Not enough beds', category: 'capacity' },
  'R-STAY-UNAVAILABLE': { order: 21, title: 'Accommodation unavailable', category: 'capacity' },
  'R-BUDGET-CEILING': { order: 30, title: 'Over private budget', category: 'money' },
  'R-PREF-OVERNIGHT': { order: 40, title: 'Overnight travel restriction', category: 'preference' },
  'R-PREF-SITTING': { order: 41, title: 'Long uninterrupted sitting', category: 'preference' },
  'R-PREF-WALKING': { order: 42, title: 'Walking above comfort', category: 'preference' },
  'R-PREF-REST': { order: 44, title: 'Less free time than wanted', category: 'preference' },
  'R-PREF-MEAL': { order: 45, title: 'No meal break', category: 'preference' },
  'R-TIME-TRIMMED': { order: 43, title: 'Visit cut short by closing', category: 'time' },
  'R-EVID-FARE-UNKNOWN': { order: 50, title: 'Missing price', category: 'evidence' },
  'R-EVID-DURATION-UNKNOWN': { order: 51, title: 'Missing duration', category: 'evidence' },
  'R-EVID-CONNECTION-UNKNOWN': { order: 52, title: 'Connection unconfirmed', category: 'evidence' },
  'R-EVID-HOURS-UNKNOWN': { order: 53, title: 'Hours unknown', category: 'evidence' },
  'R-EVID-RETURN-UNKNOWN': { order: 54, title: 'Return time uncertain', category: 'evidence' },
  'R-EVID-BUDGET-UNCONFIRMED': { order: 55, title: 'Budget unconfirmed', category: 'evidence' },
  'R-EVID-ROUTE-UNKNOWN': { order: 56, title: 'No known route', category: 'evidence' },
  'R-EVID-STALE': { order: 57, title: 'Stale information', category: 'evidence' },
} as const satisfies Record<string, { order: number; title: string; category: string }>;

export type RuleId = keyof typeof RULES;

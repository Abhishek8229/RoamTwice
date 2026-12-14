import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export const register = new Registry();
collectDefaultMetrics({ register });

export const httpDuration = new Histogram({
  name: 'roamtwice_http_request_duration_seconds',
  help: 'HTTP request duration by route template and status class',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [register],
});

export const wsConnections = new Gauge({
  name: 'roamtwice_ws_connections',
  help: 'Open WebSocket connections',
  registers: [register],
});
export const revisionsCommitted = new Counter({
  name: 'roamtwice_revisions_committed_total',
  help: 'Committed plan revisions',
  registers: [register],
});
export const staleWrites = new Counter({
  name: 'roamtwice_stale_writes_total',
  help: 'Rejected stale revision writes',
  registers: [register],
});
export const repairOutcomes = new Counter({
  name: 'roamtwice_repair_outcomes_total',
  help: 'Repair search outcomes',
  labelNames: ['status'] as const,
  registers: [register],
});
export const syncCommands = new Counter({
  name: 'roamtwice_offline_sync_commands_total',
  help: 'Offline commands replayed',
  labelNames: ['result'] as const,
  registers: [register],
});

#!/usr/bin/env node
/**
 * Monthly cost worksheet for the Terraform topology in infra/terraform, using unit prices captured
 * from the AWS Price List bulk API (scripts/cost/prices.mjs) on the date recorded below.
 *
 *   node scripts/cost/worksheet.mjs            -> Markdown tables (pasted into docs/AWS_DEPLOYMENT.md)
 *
 * Every number is an estimate for the stated assumptions, before tax, credits, Free Tier and
 * Savings Plans. Re-run prices.mjs before relying on it and confirm in https://calculator.aws/.
 */
const HOURS = 730;

// ap-south-1 on-demand unit prices (USD). Sources: AWS Price List offers published 2026-12-10..14
// (AmazonECS, AmazonRDS, AmazonElastiCache, AWSELB, AmazonS3, AmazonCloudWatch, AWSSecretsManager,
// AmazonVPC, AmazonECR, AWSDataTransfer) and the AmazonEC2 offer of 2026-12-14 for NAT gateway SKUs
// DJ4GYZ29AWV3WFQX (hours) and U3B5F5D6AU5THP8V (GB processed).
const P = {
  fargate: {
    X86_64: { vcpu: 0.04256, gb: 0.004655 },
    ARM64: { vcpu: 0.02383, gb: 0.00261 },
  },
  rds: {
    'db.t4g.micro': { single: 0.021, multi: 0.042 },
    'db.t4g.small': { single: 0.042, multi: 0.084 },
    'db.t4g.medium': { single: 0.084, multi: 0.167 },
  },
  rdsGp3GbMonth: 0.131,
  valkey: { 'cache.t4g.micro': 0.016, 'cache.t4g.small': 0.0328 },
  albHour: 0.0239,
  albLcuHour: 0.008,
  natHour: 0.056,
  natGb: 0.056,
  publicIpv4Hour: 0.005,
  s3GbMonth: 0.025,
  s3PutPer1k: 0.005,
  s3GetPer1k: 0.0004,
  logsIngestGb: 0.67,
  logsStoreGbMonth: 0.03,
  alarmMonth: 0.1,
  metricMonth: 0.3,
  secretMonth: 0.4,
  ecrGbMonth: 0.1,
  egressGb: 0.1093, // after the 100 GB/month aggregated free allowance
  egressFreeGb: 100,
};

const scenarios = [
  {
    name: 'Idle staging',
    note: 'Deployed with Terraform defaults, almost no traffic',
    arch: 'X86_64',
    tasks: { web: [0.5, 1, 1], api: [0.5, 1, 1], worker: [1, 2, 1], optimizer: [0.25, 0.5, 0] },
    db: ['db.t4g.micro', 'single', 20],
    cache: ['cache.t4g.micro', 1],
    natGateways: 1,
    lcu: 0.2,
    natGb: 2,
    logsGb: 2,
    s3Gb: 1,
    s3Puts: 1_000,
    s3Gets: 10_000,
    egressGb: 5,
    metrics: 30,
    ecrGb: 10,
  },
  {
    name: 'Light',
    note: '~500 weekly active travellers, ~50 recap renders/month',
    arch: 'X86_64',
    tasks: { web: [0.5, 1, 1], api: [0.5, 1, 1], worker: [1, 2, 1], optimizer: [0.25, 0.5, 1] },
    db: ['db.t4g.small', 'single', 20],
    cache: ['cache.t4g.micro', 1],
    natGateways: 1,
    lcu: 1,
    natGb: 10,
    logsGb: 15,
    s3Gb: 40,
    s3Puts: 20_000,
    s3Gets: 300_000,
    egressGb: 150,
    metrics: 60,
    ecrGb: 15,
  },
  {
    name: 'Larger',
    note: '~10,000 weekly active travellers, Multi-AZ database, 2 NAT gateways',
    arch: 'X86_64',
    tasks: { web: [0.5, 1, 3], api: [1, 2, 3], worker: [1, 2, 2], optimizer: [0.25, 0.5, 1] },
    db: ['db.t4g.medium', 'multi', 100],
    cache: ['cache.t4g.small', 1],
    natGateways: 2,
    lcu: 8,
    natGb: 80,
    logsGb: 150,
    s3Gb: 500,
    s3Puts: 400_000,
    s3Gets: 6_000_000,
    egressGb: 2_000,
    metrics: 150,
    ecrGb: 20,
  },
];

const money = (n) => `$${n.toFixed(2)}`;

function cost(s) {
  const fp = P.fargate[s.arch];
  const lines = [];
  let fargate = 0;
  for (const [svc, [vcpu, gb, count]] of Object.entries(s.tasks)) {
    const m = (vcpu * fp.vcpu + gb * fp.gb) * HOURS * count;
    fargate += m;
  }
  lines.push(['Fargate tasks (web, api, worker, optimizer)', fargate]);
  const [cls, az, gb] = s.db;
  lines.push([
    'RDS for PostgreSQL (instance + gp3 storage)',
    P.rds[cls][az] * HOURS + gb * P.rdsGp3GbMonth * (az === 'multi' ? 2 : 1),
  ]);
  lines.push(['ElastiCache for Valkey', P.valkey[s.cache[0]] * HOURS * s.cache[1]]);
  lines.push([
    'Application Load Balancer (hours + LCU)',
    (P.albHour + s.lcu * P.albLcuHour) * HOURS,
  ]);
  lines.push([
    'NAT gateway (hours + GB processed)',
    s.natGateways * P.natHour * HOURS + s.natGb * P.natGb,
  ]);
  // Public IPv4: 2 ALB nodes (one per AZ) + one Elastic IP per NAT gateway.
  lines.push(['Public IPv4 addresses', (2 + s.natGateways) * P.publicIpv4Hour * HOURS]);
  lines.push([
    'Data transfer out to the internet',
    Math.max(0, s.egressGb - P.egressFreeGb) * P.egressGb,
  ]);
  lines.push([
    'S3 storage + requests',
    s.s3Gb * P.s3GbMonth + (s.s3Puts / 1000) * P.s3PutPer1k + (s.s3Gets / 1000) * P.s3GetPer1k,
  ]);
  lines.push([
    'CloudWatch logs, 8 alarms, Container Insights metrics',
    s.logsGb * (P.logsIngestGb + P.logsStoreGbMonth) + 8 * P.alarmMonth + s.metrics * P.metricMonth,
  ]);
  lines.push(['Secrets Manager (app + RDS master)', 2 * P.secretMonth]);
  lines.push(['ECR image storage', s.ecrGb * P.ecrGbMonth]);
  const total = lines.reduce((a, [, v]) => a + v, 0);
  return { lines, total };
}

const results = scenarios.map((s) => ({ s, ...cost(s) }));
console.log(`| Line item | ${results.map((r) => r.s.name).join(' | ')} |`);
console.log(`| --- | ${results.map(() => '---:').join(' | ')} |`);
for (let i = 0; i < results[0].lines.length; i++) {
  console.log(
    `| ${results[0].lines[i][0]} | ${results.map((r) => money(r.lines[i][1])).join(' | ')} |`,
  );
}
console.log(
  `| **Estimated monthly total** | ${results.map((r) => `**${money(r.total)}**`).join(' | ')} |`,
);
console.log('');
for (const r of results) console.log(`- **${r.s.name}**: ${r.s.note}.`);

// Savings levers, quantified against the idle scenario.
const idle = scenarios[0];
const arm = cost({ ...idle, arch: 'ARM64' }).total;
console.log('');
console.log(
  `- Graviton (ARM64) tasks for the idle scenario: ${money(arm)} (${money(results[0].total - arm)} less).`,
);
console.log(
  `- Without the NAT gateway (tasks in public subnets with public IPs, security groups unchanged): about ${money(P.natHour * HOURS + idle.natGb * P.natGb - 3 * P.publicIpv4Hour * HOURS)} less.`,
);

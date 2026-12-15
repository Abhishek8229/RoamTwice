#!/usr/bin/env node
/**
 * Pulls on-demand unit prices for the RoamTwice AWS topology from the public AWS Price List bulk
 * API (no credentials, no account). Prints a JSON document with each price, its SKU and the offer
 * publication date, which docs/AWS_DEPLOYMENT.md cites in the cost worksheet.
 *
 *   node scripts/cost/prices.mjs [region]      (default ap-south-1)
 *
 * The EC2 offer file (~300 MB) is skipped; NAT gateway and public IPv4 prices come from the VPC offer
 * when present and otherwise must be read from https://aws.amazon.com/vpc/pricing/.
 */
const region = process.argv[2] ?? 'ap-south-1';
const BASE = 'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws';

async function offer(service) {
  const r = await fetch(`${BASE}/${service}/current/${region}/index.json`);
  if (!r.ok) throw new Error(`${service}: HTTP ${r.status}`);
  return r.json();
}

/** Every OnDemand price dimension of products whose attributes match `pred`. */
function find(o, pred) {
  const out = [];
  for (const [sku, p] of Object.entries(o.products)) {
    if (!pred(p.attributes ?? {}, p)) continue;
    for (const term of Object.values(o.terms?.OnDemand?.[sku] ?? {})) {
      for (const d of Object.values(term.priceDimensions)) {
        out.push({
          sku,
          usagetype: p.attributes.usagetype,
          description: d.description,
          unit: d.unit,
          usd: Number(d.pricePerUnit.USD),
          beginRange: d.beginRange,
          endRange: d.endRange,
        });
      }
    }
  }
  return out;
}

const result = { region, generatedAt: new Date().toISOString(), offers: {}, prices: {} };
const add = (key, service, o, rows) => {
  result.offers[service] = o.publicationDate;
  result.prices[key] = rows;
};

const ecs = await offer('AmazonECS');
add(
  'fargate',
  'AmazonECS',
  ecs,
  find(ecs, (a) => /Fargate-(ARM-)?(vCPU-Hours:perCPU|GB-Hours)$/.test(a.usagetype ?? '')),
);
add(
  'fargateEphemeralStorage',
  'AmazonECS',
  ecs,
  find(ecs, (a) => /Fargate-EphemeralStorage-GB-Hours$/.test(a.usagetype ?? '')),
);

const rds = await offer('AmazonRDS');
add(
  'rdsPostgres',
  'AmazonRDS',
  rds,
  find(
    rds,
    (a) =>
      a.databaseEngine === 'PostgreSQL' &&
      ['db.t4g.micro', 'db.t4g.small', 'db.t4g.medium', 'db.m7g.large'].includes(a.instanceType) &&
      ['Single-AZ', 'Multi-AZ'].includes(a.deploymentOption),
  ).map((r) => ({ ...r })),
);
add(
  'rdsStorageGp3',
  'AmazonRDS',
  rds,
  find(
    rds,
    (a) =>
      a.volumeType === 'General Purpose-GP3' &&
      a.databaseEngine === 'PostgreSQL' &&
      a.deploymentOption === 'Single-AZ',
  ),
);
add(
  'rdsBackup',
  'AmazonRDS',
  rds,
  find(rds, (a) => /ChargedBackupUsage/.test(a.usagetype ?? '')),
);

const cache = await offer('AmazonElastiCache');
add(
  'elasticache',
  'AmazonElastiCache',
  cache,
  find(
    cache,
    (a) =>
      ['cache.t4g.micro', 'cache.t4g.small', 'cache.m7g.large'].includes(a.instanceType) &&
      /valkey|redis/i.test(a.cacheEngine ?? ''),
  ),
);

const elb = await offer('AWSELB');
add(
  'alb',
  'AWSELB',
  elb,
  find(elb, (a) => /LoadBalancerUsage|LCUUsage/.test(a.usagetype ?? '') && a.productFamily !== 'x'),
);

const s3 = await offer('AmazonS3');
add(
  's3',
  'AmazonS3',
  s3,
  find(
    s3,
    (a) =>
      /TimedStorage-ByteHrs$|Requests-Tier1$|Requests-Tier2$/.test(a.usagetype ?? '') &&
      !/INT|SIA|ZIA|GLACIER|GDA|XZ/.test(a.usagetype ?? ''),
  ),
);

const cw = await offer('AmazonCloudWatch');
add(
  'cloudwatch',
  'AmazonCloudWatch',
  cw,
  find(cw, (a) =>
    /DataProcessing-Bytes$|TimedStorage-ByteHrs$|CW:AlarmMonitorUsage$|CW:MetricMonitorUsage$/.test(
      a.usagetype ?? '',
    ),
  ),
);

const sm = await offer('AWSSecretsManager');
add(
  'secretsManager',
  'AWSSecretsManager',
  sm,
  find(sm, () => true),
);

const vpc = await offer('AmazonVPC');
add(
  'vpc',
  'AmazonVPC',
  vpc,
  find(vpc, (a) => /PublicIPv4|NatGateway|VpcEndpoint-Hours/.test(a.usagetype ?? '')),
);

const ecr = await offer('AmazonECR');
add(
  'ecr',
  'AmazonECR',
  ecr,
  find(ecr, (a) => /TimedStorage-ByteHrs/.test(a.usagetype ?? '')),
);

const dt = await offer('AWSDataTransfer');
add(
  'dataTransferOut',
  'AWSDataTransfer',
  dt,
  find(dt, (a) => a.transferType === 'AWS Outbound' && a.toLocation === 'External'),
);

console.log(JSON.stringify(result, null, 2));

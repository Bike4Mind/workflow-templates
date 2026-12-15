'use strict';

// What a preview stage must borrow from its account, or leave out. A "fee" rule
// follows the caller's level. A "quota" rule only ever warns: the resource is
// free, but every stage in the account draws on one small limit.
const RULES = [
  {
    id: 'network',
    kind: 'fee',
    types: [
      'aws:ec2/vpc:Vpc',
      'aws:ec2/natGateway:NatGateway',
      'aws:ec2/vpcEndpoint:VpcEndpoint',
      'aws:ec2/eip:Eip',
      'aws:ec2/instance:Instance',
    ],
    fix: 'Use the VPC the account already has (read its id from a variable). Build one on permanent stages only.',
  },
  {
    id: 'load-balancer',
    kind: 'fee',
    types: [
      'aws:lb/loadBalancer:LoadBalancer',
      'aws:alb/loadBalancer:LoadBalancer',
      'aws:elb/loadBalancer:LoadBalancer',
    ],
    fix: 'Add a target group and listener rules to the load balancer the account shares.',
  },
  {
    id: 'database',
    kind: 'fee',
    types: [
      'aws:rds/cluster:Cluster',
      'aws:rds/clusterInstance:ClusterInstance',
      'aws:rds/instance:Instance',
      'aws:rds/proxy:Proxy',
      'aws:elasticache/cluster:Cluster',
      'aws:elasticache/replicationGroup:ReplicationGroup',
      'aws:elasticache/serverlessCache:ServerlessCache',
      'aws:memorydb/cluster:Cluster',
      'aws:docdb/cluster:Cluster',
      'aws:opensearch/domain:Domain',
    ],
    fix: 'Leave the database off a preview, or use one shared cluster with a database per stage.',
  },
  {
    id: 'secret-or-key',
    kind: 'fee',
    types: ['aws:secretsmanager/secret:Secret', 'aws:kms/key:Key'],
    fix: 'Keep stage values in SSM parameters (sst.Secret does) and use the key the account shares.',
  },
  {
    id: 'web-acl',
    kind: 'fee',
    types: ['aws:wafv2/webAcl:WebAcl'],
    fix: 'Attach the web ACL the account already has, looked up by name.',
  },
  {
    id: 'background-work',
    kind: 'fee',
    types: [
      'aws:scheduler/schedule:Schedule',
      'aws:cloudwatch/metricAlarm:MetricAlarm',
      'aws:cloudwatch/compositeAlarm:CompositeAlarm',
      'aws:cloudwatch/dashboard:Dashboard',
    ],
    fix: 'Create crons, alarms and dashboards on permanent stages only. Skip them, do not disable them.',
  },
  {
    id: 'cache-policy',
    kind: 'quota',
    types: ['aws:cloudfront/cachePolicy:CachePolicy'],
    fix: 'Pass the id of one shared cache policy. An account holds a small fixed number, and each stage that builds its own takes one.',
  },
];

const EVENT_RULE = 'aws:cloudwatch/eventRule:EventRule';
const BY_TYPE = new Map(RULES.flatMap(rule => rule.types.map(type => [type, rule])));

function parseLevel(raw) {
  if (raw === 'advisory' || raw === 'mandatory') return raw;
  throw new Error(`PREVIEW_GUARD_LEVEL must be advisory or mandatory, got '${raw ?? ''}'`);
}

function parseAllow(raw) {
  return new Set((raw ?? '').split(/[\s,]+/).filter(Boolean));
}

// An EventBridge rule is a cron only when it carries a schedule. A value that
// cannot be read yet counts as one, so the guard never passes what it cannot see.
function isScheduled(props) {
  try {
    return Boolean(props && props.scheduleExpression);
  } catch {
    return true;
  }
}

function ruleFor(type, props) {
  if (type === EVENT_RULE) return isScheduled(props) ? RULES.find(rule => rule.id === 'background-work') : undefined;
  return BY_TYPE.get(type);
}

// Returns { rule, kind, message } for a resource a preview must not create, or
// undefined. `allowed` marks a match the caller chose to let through.
function evaluate({ type, name, props }, allow = new Set()) {
  const rule = ruleFor(type, props);
  if (!rule) return undefined;
  return {
    rule: rule.id,
    kind: rule.kind,
    allowed: allow.has(type),
    message: `${name} (${type}) is not built per preview [${rule.id}]. ${rule.fix}`,
  };
}

module.exports = { RULES, EVENT_RULE, evaluate, parseAllow, parseLevel };

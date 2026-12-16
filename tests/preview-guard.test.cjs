const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const packDir = path.join(root, '.github/actions/preview-guard/pack');
const { RULES, evaluate, parseAllow, parseLevel } = require(path.join(packDir, 'rules.js'));

const resource = (type, props = {}) => ({ type, name: 'Thing', props });

test('every listed type is refused, under the rule that lists it', () => {
  for (const rule of RULES) {
    for (const type of rule.types) {
      const found = evaluate(resource(type));
      assert.equal(found?.rule, rule.id, type);
      assert.equal(found.kind, rule.kind, type);
      assert.equal(found.allowed, false, type);
      assert.match(found.message, new RegExp(`Thing \\(${type.replace(/[/]/g, '\\/')}\\)`));
    }
  }
});

test('what costs nothing while idle passes', () => {
  for (const type of [
    'aws:lambda/function:Function',
    'aws:lambda/eventSourceMapping:EventSourceMapping',
    'aws:sqs/queue:Queue',
    'aws:dynamodb/table:Table',
    'aws:s3/bucketV2:BucketV2',
    'aws:ssm/parameter:Parameter',
    'aws:iam/role:Role',
    'aws:cloudwatch/logGroup:LogGroup',
    'aws:cloudwatch/eventBus:EventBus',
    'aws:cloudfront/distribution:Distribution',
    'aws:cloudfront/function:Function',
    'aws:apigatewayv2/api:Api',
    'aws:ecs/cluster:Cluster',
    'aws:lb/targetGroup:TargetGroup',
    'aws:lb/listenerRule:ListenerRule',
    'aws:secretsmanager/secretVersion:SecretVersion',
  ]) {
    assert.equal(evaluate(resource(type)), undefined, type);
  }
});

test('an EventBridge rule is a cron only when it carries a schedule', () => {
  const type = 'aws:cloudwatch/eventRule:EventRule';
  assert.equal(evaluate(resource(type, { scheduleExpression: 'rate(1 hour)' }))?.rule, 'background-work');
  assert.equal(evaluate(resource(type, { eventPattern: '{"source":["app"]}' })), undefined);
  assert.equal(evaluate(resource(type, {})), undefined);
});

test('a schedule that cannot be read yet is refused', () => {
  const unreadable = new Proxy({}, { get() { throw new Error('unknown value'); } });
  assert.equal(evaluate(resource('aws:cloudwatch/eventRule:EventRule', unreadable))?.rule, 'background-work');
});

test('the allow list marks an exact type and nothing else', () => {
  const allow = parseAllow('aws:rds/cluster:Cluster,\n  aws:kms/key:Key');
  assert.deepEqual([...allow], ['aws:rds/cluster:Cluster', 'aws:kms/key:Key']);
  assert.equal(evaluate(resource('aws:rds/cluster:Cluster'), allow).allowed, true);
  assert.equal(evaluate(resource('aws:rds/clusterInstance:ClusterInstance'), allow).allowed, false);
  assert.equal(parseAllow('').size, 0);
  assert.equal(parseAllow(undefined).size, 0);
});

test('only the cache policy is a quota rule, so only it is exempt from mandatory', () => {
  const quota = RULES.filter(rule => rule.kind === 'quota');
  assert.deepEqual(quota.map(rule => rule.id), ['cache-policy']);
  assert.ok(RULES.every(rule => rule.kind === 'fee' || rule.kind === 'quota'));
});

test('the level is advisory or mandatory and anything else stops the pack', () => {
  assert.equal(parseLevel('advisory'), 'advisory');
  assert.equal(parseLevel('mandatory'), 'mandatory');
  for (const bad of ['off', '', undefined, 'Mandatory', 'false']) assert.throws(() => parseLevel(bad), /PREVIEW_GUARD_LEVEL/);
});

test('no type is listed twice', () => {
  const all = RULES.flatMap(rule => rule.types);
  assert.equal(new Set(all).size, all.length);
});

test('the pack pins its one dependency and ships a lockfile with integrity hashes', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(packDir, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies), ['@pulumi/policy']);
  assert.match(pkg.dependencies['@pulumi/policy'], /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(fs.readFileSync(path.join(packDir, 'package-lock.json'), 'utf8'));
  const installed = Object.entries(lock.packages).filter(([name]) => name !== '');
  assert.ok(installed.length > 0);
  for (const [name, entry] of installed) assert.ok(entry.integrity, name);
  assert.equal(lock.packages['node_modules/@pulumi/policy'].version, pkg.dependencies['@pulumi/policy']);
});

test('the action refuses an unknown level and installs from the lockfile without scripts', () => {
  const action = fs.readFileSync(path.join(root, '.github/actions/preview-guard/action.yml'), 'utf8');
  assert.match(action, /advisory\|mandatory\) ;;/);
  assert.match(action, /\*\)\n\s+echo "::error::preview_guard must be off, advisory or mandatory/);
  assert.match(action, /npm ci --omit=dev --ignore-scripts/);
  assert.doesNotMatch(action, /npm install/);
});

const workflow = fs.readFileSync(path.join(root, '.github/workflows/sst-deploy.yml'), 'utf8');
const jobBlock = name => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, name);
  const next = workflow.slice(start + 1).search(/\n  [a-z][a-z-]*:\n/);
  return next === -1 ? workflow.slice(start) : workflow.slice(start, start + 1 + next);
};

test('the guard is off unless a caller asks for it', () => {
  assert.match(workflow, /\n      preview_guard:\n(?:.*\n){2}        type: string\n        default: 'off'\n/);
  assert.match(workflow, /\n      preview_guard_allow:\n(?:.*\n){2}        type: string\n        default: ''\n/);
});

test('only the preview job prepares the guard or passes a policy to sst', () => {
  for (const name of ['validate', 'deploy-staging', 'deploy-production', 'prod-notify']) {
    const block = jobBlock(name);
    assert.doesNotMatch(block, /preview-guard|--policy|PREVIEW_GUARD/, name);
  }
  const preview = jobBlock('preview-deploy');
  assert.match(preview, /- name: Prepare preview guard\n        id: guard\n        if: inputs\.preview_guard != 'off'\n        uses: Bike4Mind\/workflow-templates\/\.github\/actions\/preview-guard@[0-9a-f]{40}\n        with:\n          level: \$\{\{ inputs\.preview_guard \}\}/);
  assert.match(preview, /GUARD_PACK: \$\{\{ steps\.guard\.outputs\.pack \}\}/);
  assert.match(preview, /PREVIEW_GUARD_LEVEL: \$\{\{ inputs\.preview_guard \}\}/);
  assert.match(preview, /PREVIEW_GUARD_ALLOW: \$\{\{ inputs\.preview_guard_allow \}\}/);
  assert.match(preview, /pnpm sst deploy --stage "\$STAGE" "\$\{policy\[@\]\}"/);
});

test('with the guard off the deploy command carries no policy flag', () => {
  const preview = jobBlock('preview-deploy');
  assert.match(preview, /policy=\(\)\n\s+if \[ -n "\$GUARD_PACK" \]; then\n\s+policy=\(--policy "\$GUARD_PACK"\)\n\s+fi/);
});

test('the guard is prepared after the PR is known open and before the deploy', () => {
  const preview = jobBlock('preview-deploy');
  assert.ok(preview.indexOf('Verify PR is still open') < preview.indexOf('Prepare preview guard'));
  assert.ok(preview.indexOf('Prepare preview guard') < preview.indexOf('- name: Deploy'));
});

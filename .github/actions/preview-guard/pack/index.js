'use strict';

const fs = require('node:fs');
const { PolicyPack } = require('@pulumi/policy');
const { evaluate, parseAllow, parseLevel } = require('./rules');

const level = parseLevel(process.env.PREVIEW_GUARD_LEVEL);
const allow = parseAllow(process.env.PREVIEW_GUARD_ALLOW);

function summarise(line) {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${line}\n`);
  } catch {
    // The summary is a convenience; the deploy output already carries the finding.
  }
}

function check(kind) {
  return (args, report) => {
    const found = evaluate(args, allow);
    if (!found || found.kind !== kind) return;
    if (found.allowed) {
      summarise(`- Preview guard, allowed by the caller: \`${args.name}\` (\`${args.type}\`)`);
      return;
    }
    summarise(`- Preview guard, ${kind === 'fee' ? level : 'advisory'}: ${found.message}`);
    report(found.message);
  };
}

new PolicyPack('preview-guard', {
  policies: [
    {
      name: 'preview-standing-fee',
      description: 'A preview stage borrows what bills while idle and runs no background work.',
      enforcementLevel: level,
      validateResource: check('fee'),
    },
    {
      name: 'preview-account-quota',
      description: 'A preview stage should not draw on a small per-account quota.',
      enforcementLevel: 'advisory',
      validateResource: check('quota'),
    },
  ],
});

from pathlib import Path
import re
import unittest

WORKFLOWS = Path(__file__).parents[1] / 'workflows'
MINT = '      - uses: actions/create-github-app-token@v3\n'


def token_steps(name):
    source = (WORKFLOWS / name).read_text()
    return [chunk.split('\n      - ')[0] for chunk in source.split(MINT)[1:]]


class EnvironmentToken(unittest.TestCase):
    def assert_narrow_org_bot(self, step, permissions=('permission-administration: write',)):
        self.assertIn('app-id: ${{ vars.NEXUS_BOT_APP_ID }}', step)
        self.assertIn('private-key: ${{ secrets.NEXUS_BOT_PRIVATE_KEY }}', step)
        self.assertEqual(sorted(re.findall(r'^ +(permission-[a-z-]+: \w+)$', step, re.M)), sorted(permissions))
        # No owner/repositories input: the token covers the calling repo only.
        self.assertNotIn('owner:', step)
        self.assertNotIn('repositories:', step)

    def test_cleanup_mints_one_narrow_token(self):
        steps = token_steps('sst-preview-cleanup.yml')
        self.assertEqual(len(steps), 1)
        self.assert_narrow_org_bot(steps[0])

    def test_sweep_mints_narrow_tokens_only_when_configured(self):
        steps = token_steps('sst-preview-sweep.yml')
        self.assertEqual(len(steps), 2)
        # The first deletes one known environment. The second also lists them,
        # and listing is an Actions read.
        self.assert_narrow_org_bot(steps[0])
        self.assert_narrow_org_bot(steps[1], ('permission-administration: write', 'permission-actions: read'))
        for step in steps:
            self.assertIn("if: vars.NEXUS_BOT_APP_ID != ''", step)

    def test_no_reference_to_a_bot_the_org_does_not_have(self):
        for name in ('sst-preview-cleanup.yml', 'sst-preview-sweep.yml'):
            self.assertNotIn('B4M_CI_BOT', (WORKFLOWS / name).read_text())


if __name__ == '__main__':
    unittest.main()

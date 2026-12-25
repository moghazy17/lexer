// Runs from the root "prepare" script, on every `npm install` and `npm ci`.
// Points git's core.hooksPath at the committed hooks, so every clone and worktree runs them.
// It never fails the install: when it cannot set the path it says why and exits 0.
import { spawnSync } from 'node:child_process';

const hooksPath = '.githooks';
const git = (...args) => spawnSync('git', args, { encoding: 'utf8' });

const repository = git('rev-parse', '--git-common-dir');
if (repository.status !== 0) {
  // No .git here, or no git at all (a tarball, a container image).
  console.log(`prepare: core.hooksPath not set, no git repository here (${repository.error?.message ?? repository.stderr.trim()})`);
} else {
  const configured = git('config', 'core.hooksPath', hooksPath);
  if (configured.status !== 0) console.error(`prepare: could not set core.hooksPath, so the pre-push hook is not active: ${configured.stderr.trim()}`);
  else console.log(`prepare: core.hooksPath = ${hooksPath}`);
}

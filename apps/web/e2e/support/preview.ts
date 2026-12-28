/// <reference types="node" />
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accessAdminAud, accessTeamDomain, adminEmail, persistDir, previewPort } from './access.js';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const previewVarsDir = resolve(webRoot, '.wrangler', 'e2e', 'preview-vars');
const builtWranglerPath = resolve(webRoot, 'dist', 'server', 'wrangler.json');

function run(command: string, args: readonly string[], env: NodeJS.ProcessEnv = process.env): void {
  const options = { cwd: webRoot, stdio: 'inherit' as const, env, shell: process.platform === 'win32' };
  const result = spawnSync(command, [...args], options);
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function pointPreviewAtTestVars(): void {
  mkdirSync(previewVarsDir, { recursive: true });
  writeFileSync(resolve(previewVarsDir, '.dev.vars'), [
    `ACCESS_TEAM_DOMAIN=${accessTeamDomain}`,
    `ACCESS_ADMIN_AUD=${accessAdminAud}`,
    `ADMIN_EMAIL=${adminEmail}`,
    '',
  ].join('\n'));
  const wrangler = JSON.parse(readFileSync(builtWranglerPath, 'utf8')) as {
    userConfigPath: string;
    vars: Record<string, string>;
  };
  wrangler.userConfigPath = resolve(previewVarsDir, 'wrangler.jsonc');
  wrangler.vars = {
    ...wrangler.vars,
    ACCESS_TEAM_DOMAIN: accessTeamDomain,
    ACCESS_ADMIN_AUD: accessAdminAud,
    ADMIN_EMAIL: adminEmail,
  };
  writeFileSync(builtWranglerPath, `${JSON.stringify(wrangler)}\n`);
}

rmSync(resolve(webRoot, persistDir), { recursive: true, force: true });
run('npx', ['astro', 'build']);
pointPreviewAtTestVars();
run('npx', ['tsx', 'scripts/seed.ts', '--persist-to', persistDir]);

const preview = spawn('npx', ['astro', 'preview', '--port', String(previewPort), '--host', '127.0.0.1'], {
  cwd: webRoot,
  stdio: 'inherit',
  env: { ...process.env, LEXER_E2E_PERSIST: persistDir },
  shell: process.platform === 'win32',
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => preview.kill(signal));
}
preview.on('exit', code => process.exit(code ?? 1));

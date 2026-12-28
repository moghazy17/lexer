/// <reference types="node" />
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportJWK, exportPKCS8, generateKeyPair, importPKCS8, SignJWT, type JWTPayload } from 'jose';

export const previewPort = 4394;
export const keyServerPort = 4396;
export const persistDir = '.wrangler/e2e-persist';
export const accessTeamDomain = `http://127.0.0.1:${keyServerPort}`;
export const accessAdminAud = 'lexer-web-e2e';
export const adminEmail = 'admin@example.com';

const webRoot = fileURLToPath(new URL('../..', import.meta.url));
const keyDir = resolve(webRoot, '.wrangler', 'e2e');
const privateKeyPath = resolve(keyDir, 'admin.pkcs8');
const publicJwkPath = resolve(keyDir, 'admin.jwk.json');
const kid = 'lexer-e2e';

async function writeKeyPair(): Promise<void> {
  const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true });
  mkdirSync(keyDir, { recursive: true });
  writeFileSync(privateKeyPath, await exportPKCS8(privateKey));
  writeFileSync(publicJwkPath, JSON.stringify({ ...await exportJWK(publicKey), kid, alg: 'RS256', use: 'sig' }));
}

export async function adminToken(overrides: JWTPayload = {}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const privateKey = await importPKCS8(readFileSync(privateKeyPath, 'utf8'), 'RS256');
  return new SignJWT({
    iss: accessTeamDomain,
    aud: [accessAdminAud],
    email: adminEmail,
    nbf: now - 10,
    iat: now - 10,
    exp: now + 300,
    ...overrides,
  }).setProtectedHeader({ alg: 'RS256', kid }).sign(privateKey);
}

async function serveKeys(): Promise<void> {
  await writeKeyPair();
  const certs = JSON.stringify({ keys: [JSON.parse(readFileSync(publicJwkPath, 'utf8'))] });
  createServer((request, response) => {
    if (request.url === '/cdn-cgi/access/certs') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(certs);
      return;
    }
    response.writeHead(404);
    response.end();
  }).listen(keyServerPort, '127.0.0.1');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await serveKeys();
}

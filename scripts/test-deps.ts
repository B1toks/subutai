/* Dependency and secret-hygiene guards (security branch 2026-12).
 *
 *  1. vite is 8.1.6 or later (the advisories fixed in 8.1.x).
 *  2. firebase stays on 12.13.x: @firebase/firestore from firebase 12.15 on
 *     pulls re2js into the first load (+59 KB gzip, measured with 12.19), and
 *     `npm audit fix` bumps it there inside a ^12 range. Nothing in that bump
 *     fixes an advisory of the shipped bundle; the websocket-driver fix is a
 *     transitive update that 12.13 takes too. Lift this only with a first-load
 *     measurement (scripts/test-first-load.ts).
 *  3. re2js is nowhere in node_modules, at any depth.
 *  4. .env files are ignored by git, .env.example is not.
 *  5. The Firebase web key is written in one place (src/firebase/client.ts):
 *     no script carries its own copy (scripts/firebase-config.mjs reads it).
 *
 * Run: Git Bash  npx tsx scripts/test-deps.ts
 *      PowerShell npx.cmd tsx scripts/test-deps.ts
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const fails: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) fails.push(what);
};
const pkgOf = (name: string) =>
  JSON.parse(readFileSync(path.join(root, 'node_modules', name, 'package.json'), 'utf8')) as {
    version: string;
    dependencies?: Record<string, string>;
  };
const ver = (v: string) => v.split('.').map(Number);

const vite = ver(pkgOf('vite').version);
check(vite[0] > 8 || (vite[0] === 8 && (vite[1] > 1 || (vite[1] === 1 && vite[2] >= 6))), `vite ${pkgOf('vite').version} >= 8.1.6`);

const fb = pkgOf('firebase');
const [fbMajor, fbMinor] = ver(fb.version);
check(fbMajor === 12 && fbMinor === 13, `firebase ${fb.version} is 12.13.x`);
const range = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies: Record<string, string> })
  .dependencies.firebase;
check(/^~12\.13\.\d+$/.test(range), `package.json keeps firebase on ~12.13 (${range})`);
// Anywhere in node_modules, at any depth: a nested copy of
// @firebase/firestore (a version split) would bring it in just as well.
const re2js: string[] = [];
(function walk(dir: string, depth: number) {
  if (depth > 8) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const p = path.join(dir, e.name);
    if (e.name === 're2js') re2js.push(path.relative(root, p));
    else if (e.name.startsWith('@')) walk(p, depth);
    else if (existsSync(path.join(p, 'node_modules'))) walk(path.join(p, 'node_modules'), depth + 1);
  }
})(path.join(root, 'node_modules'), 0);
check(re2js.length === 0, `no re2js in node_modules${re2js.length ? `: ${re2js.join(', ')}` : ''}`);

const ignored = (f: string) => {
  try {
    execFileSync('git', ['check-ignore', '-q', f], { cwd: root });
    return true;
  } catch {
    return false;
  }
};
for (const f of ['.env', '.env.local', '.env.production.local']) check(ignored(f), `${f} is ignored by git`);
check(!ignored('.env.example'), '.env.example is tracked');

const KEY = /AIza[0-9A-Za-z_-]{35}/;
const withKey = readdirSync(path.join(root, 'scripts'))
  .filter((f) => /\.(m?js|ts)$/.test(f))
  .filter((f) => KEY.test(readFileSync(path.join(root, 'scripts', f), 'utf8')));
check(withKey.length === 0, `no script carries its own Firebase key${withKey.length ? `: ${withKey.join(', ')}` : ''}`);
check(KEY.test(readFileSync(path.join(root, 'src/firebase/client.ts'), 'utf8')), 'the key is in src/firebase/client.ts');

if (fails.length) {
  console.log(`FAIL ${fails.length} check(s)`);
  process.exit(1);
}
console.log('PASS dependency and secret-hygiene guards');

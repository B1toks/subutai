// Old clients for the old-client suites: the src/ of a tag is written out
// of git once per commit into node_modules/.cache (outside git and lint),
// so the loader runs it beside this branch's own src/. Bare imports there
// (firebase, react) resolve to the same node_modules, and its
// src/firebase/client.ts gets client-stub.mjs like ours (loader.mjs).
// v1.0.2 for v102.test.mjs; v1.2.1 (the client live when the security
// rules ship) for quota.test.mjs.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const OLD_CLIENT_REF = 'v1.0.2';

const REPO = fileURLToPath(new URL('../../', import.meta.url));

const git = (...args) => execFileSync('git', args, { cwd: REPO, maxBuffer: 256 << 20 });

/** File URL of a tagged client's src/ directory (with a trailing slash). */
export function clientSrcAt(ref) {
  const root = path.join(REPO, 'node_modules', '.cache', ref === OLD_CLIENT_REF ? 'subutai-old-client' : `subutai-client-${ref}`);
  const sha = git('rev-parse', `${ref}^{commit}`).toString().trim();
  const stamp = path.join(root, 'COMMIT');
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== sha) {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(root, { recursive: true });
    // cwd, not -C: Git Bash's GNU tar reads "C:\…" as a remote host.
    execFileSync('tar', ['-x'], { cwd: root, input: git('archive', '--format=tar', sha, 'src') });
    writeFileSync(stamp, sha);
  }
  return pathToFileURL(path.join(root, 'src') + path.sep);
}

/** File URL of the v1.0.2 client's src/ directory (with a trailing slash). */
export function oldClientSrc() {
  return clientSrcAt(OLD_CLIENT_REF);
}

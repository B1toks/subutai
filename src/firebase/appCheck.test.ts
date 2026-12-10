import { beforeEach, describe, expect, it, vi } from 'vitest';

const started = vi.hoisted(() => [] as { key: string; refresh: boolean }[]);
vi.mock('firebase/app-check', () => ({
  ReCaptchaEnterpriseProvider: class {
    key: string;
    constructor(key: string) {
      this.key = key;
    }
  },
  initializeAppCheck: (_app: unknown, o: { provider: { key: string }; isTokenAutoRefreshEnabled: boolean }) => {
    started.push({ key: o.provider.key, refresh: o.isTokenAutoRefreshEnabled });
  },
}));

const { appCheckSiteKey, startAppCheck } = await import('./appCheck');
const prod = { DEV: false, MODE: 'production' };
const KEY = '6LcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

describe('App Check switch', () => {
  beforeEach(() => {
    started.length = 0;
  });

  it('a production build with the site key starts it, reCAPTCHA Enterprise (Fraud Defense), tokens refreshed', () => {
    expect(appCheckSiteKey({ ...prod, VITE_APPCHECK_SITE_KEY: KEY })).toBe(KEY);
    expect(startAppCheck({} as never, { ...prod, VITE_APPCHECK_SITE_KEY: ` ${KEY} ` })).toBe(true);
    expect(started).toEqual([{ key: KEY, refresh: true }]);
  });

  it('no key, or an empty one: off', () => {
    expect(startAppCheck({} as never, prod)).toBe(false);
    expect(startAppCheck({} as never, { ...prod, VITE_APPCHECK_SITE_KEY: '  ' })).toBe(false);
    expect(started).toEqual([]);
  });

  it('dev (vite, the emulator stand, the e2e specs) and test runs: off, even with a key', () => {
    expect(startAppCheck({} as never, { DEV: true, MODE: 'development', VITE_APPCHECK_SITE_KEY: KEY })).toBe(false);
    expect(startAppCheck({} as never, { DEV: false, MODE: 'test', VITE_APPCHECK_SITE_KEY: KEY })).toBe(false);
    expect(started).toEqual([]);
  });

  it('client.ts starts it right after initializeApp, before Auth and Firestore, and not without import.meta.env (a Node script)', () => {
    const src = Object.values(
      import.meta.glob('./client.ts', { query: '?raw', import: 'default', eager: true }),
    )[0] as string;
    const at = (s: string) => src.indexOf(s);
    // scripts/test-*.ts load client.ts under tsx, where import.meta.env is
    // undefined (gate sec-02, test-mp-draws: "reading 'DEV'").
    expect(src).toContain('if (import.meta.env) startAppCheck(app, import.meta.env);');
    expect(at('startAppCheck(app, import.meta.env)')).toBeGreaterThan(at('initializeApp(firebaseConfig)'));
    expect(at('startAppCheck(app, import.meta.env)')).toBeLessThan(at('getAuth(app)'));
    expect(at('startAppCheck(app, import.meta.env)')).toBeLessThan(at('getFirestore(app)'));
  });
});

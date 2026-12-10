import type { FirebaseApp } from 'firebase/app';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';

/* App Check for Firestore and Auth (security branch 2026-12).
 *
 * The web key in client.ts is public, and the referrer restriction on it
 * stops browsers on other sites, not a script. App Check makes each request
 * carry a token from reCAPTCHA that a script without the site cannot get;
 * once the owner turns on enforcement in the Firebase console, Firestore
 * and Auth refuse a request without one.
 *
 * Provider: reCAPTCHA Enterprise (Google Cloud Fraud Defense),
 * ReCaptchaEnterpriseProvider. The Firebase console no longer registers
 * a classic reCAPTCHA v3 secret ("reCAPTCHA Classic is deprecated"), so
 * the app is registered with Fraud Defense, and the same site key works
 * there (checked on prod 2026-12-10: exchangeRecaptchaEnterpriseToken
 * answered 200). Fraud Defense is free for 10 000 assessments a month;
 * one token is one assessment, so the token TTL in the console (App Check
 * -> Apps -> Fraud Defense) sets the cost: a day per player, not an hour.
 *
 * On only when all of these hold, so dev, the emulator stand and the
 * e2e specs (a dev server, or a build without the key) never start it:
 *   - a production build (not `vite` dev, not a test run);
 *   - VITE_APPCHECK_SITE_KEY is set at build time (the Vercel project's
 *     environment; it is the public site key, not the secret).
 * The emulator stand and the rules tests replace client.ts as a whole, so
 * this module is not even loaded there.
 *
 * It must run before getAuth() and getFirestore() touch the network: a
 * request sent before it carries no token and is refused once enforced. */

interface AppCheckEnv {
  DEV: boolean;
  MODE: string;
  VITE_APPCHECK_SITE_KEY?: string;
}

/** The site key App Check starts with, or null when it stays off. */
export function appCheckSiteKey(env: AppCheckEnv): string | null {
  if (env.DEV || env.MODE === 'test') return null;
  const key = env.VITE_APPCHECK_SITE_KEY?.trim();
  return key ? key : null;
}

/** Starts App Check on the app when appCheckSiteKey gives a key. */
export function startAppCheck(app: FirebaseApp, env: AppCheckEnv): boolean {
  const key = appCheckSiteKey(env);
  if (!key) return false;
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(key),
    isTokenAutoRefreshEnabled: true,
  });
  return true;
}

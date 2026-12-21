import { readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/* The app version from package.json, shown in Help and on the error
 * screen so a bug report says which build it came from. */
const { version } = JSON.parse(
  readFileSync(new URL('./package.json', import.meta.url), 'utf8'),
) as { version: string };

/* V1 launch hardening — Content-Security-Policy.
 *
 * The app is a static SPA. GitHub Pages cannot send HTTP headers, so the
 * policy ships as a <meta http-equiv> tag injected at BUILD time only, and
 * the Vercel build (subutai.honchar.dev) keeps that same tag. A meta policy
 * cannot carry frame-ancestors, so vercel.json sends that one directive as
 * a header. Dev stays policy-free: Vite's HMR client, inline error overlay
 * and ws://localhost transport would all trip it.
 *
 * Every origin below maps to a real integration:
 *   script   Spotify IFrame API (+ its CDN), SoundCloud Widget API
 *            (w.soundcloud.com/player/api.js), Deezer JSONP BPM lookup,
 *            'wasm-unsafe-eval' for the essentia.js WASM beat tracker.
 *   connect  Firebase Auth (identitytoolkit / securetoken) and Firestore
 *            (firestore.googleapis.com), all under *.googleapis.com;
 *            Twitch IRC websocket, 7TV + ivr.fi emote lookups, Spotify
 *            and SoundCloud oEmbed (soundcloud.com/oembed), Google Fonts.
 *            The app does not use the Realtime Database, so
 *            *.firebaseio.com is not allowed.
 *   frame    the Spotify and SoundCloud embed players; Firebase auth
 *            helper iframe. The SoundCloud widget talks to the page by
 *            postMessage only, so it needs no connect-src of its own.
 *            SoundCloud sources are path-scoped (player/api.js, /player/,
 *            /oembed): the only paths the app loads from them.
 *   App Check (src/firebase/appCheck.ts, only in a build with
 *            VITE_APPCHECK_SITE_KEY): reCAPTCHA v3 loads its script from
 *            www.google.com/recaptcha and www.gstatic.com/recaptcha, runs in
 *            an invisible frame from www.google.com/recaptcha (or
 *            recaptcha.google.com) and posts back to www.google.com/recaptcha
 *            (Google's reCAPTCHA FAQ on CSP); the token exchange goes to
 *            content-firebaseappcheck.googleapis.com, already under
 *            *.googleapis.com. Paths, not the whole google.com.
 *   img      7TV emote CDN; blob:/data: for generated canvases.
 *   media    blob: for the local-file music mode.
 *   Audius   (media + connect) the <audio> player and the beat analysis
 *            read the stream (media: /v1/tracks/ only; connect: /v1/ for
 *            resolve and playlists too), which redirects api.audius.co →
 *            creatornode.audius.co/tracks/ → one R2 bucket host (measured
 *            2026-12-21; a redirect is matched on host only). If Audius
 *            moves its storage, playback fails with an error line in the
 *            player — the hosts here are the place to update.
 * Inline <style> attributes are used throughout React, hence
 * style-src 'unsafe-inline' (style-only, scripts stay strict).
 */
const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  // The Spotify IFrame API bootstrap (open.spotify.com) chain-loads its real
  // bundle from embed-cdn.spotifycdn.com (wildcard covers CDN renames), and
  // that bundle evaluates code strings at runtime — verified in the
  // production preview: without 'unsafe-eval' the player never initialises.
  // The policy still forbids inline scripts and any origin not listed here,
  // which is where the real XSS protection lives.
  "script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval' https://open.spotify.com https://*.spotifycdn.com https://w.soundcloud.com/player/api.js https://api.deezer.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https://cdn.7tv.app",
  "media-src 'self' blob: https://api.audius.co/v1/tracks/ https://creatornode.audius.co/tracks/ https://validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com",
  "worker-src 'self' blob:",
  "child-src 'self' blob: https://open.spotify.com",
  "frame-src https://open.spotify.com https://w.soundcloud.com/player/ https://subutai-chess.firebaseapp.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/",
  "connect-src 'self' https://*.googleapis.com https://open.spotify.com https://*.spotifycdn.com https://soundcloud.com/oembed https://api.audius.co/v1/ https://creatornode.audius.co/tracks/ https://validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com https://api.deezer.com https://7tv.io https://api.ivr.fi wss://irc-ws.chat.twitch.tv https://fonts.googleapis.com https://fonts.gstatic.com https://www.google.com/recaptcha/",
  'upgrade-insecure-requests',
].join('; ');

function cspPlugin(): Plugin {
  return {
    name: 'subutai-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP },
            injectTo: 'head-prepend',
          },
        ],
      };
    },
  };
}

/* Public base path. Unset, it is /subutai/ — GitHub Pages and the QA specs
 * rely on that. The subutai.honchar.dev build sets VITE_BASE=/ to serve the
 * app from the domain root. Vite keeps a base without its trailing slash
 * as-is, so the service worker would register at "/subutaisw.js"; and a
 * leading "//" is a protocol-relative URL to another host. A bad value
 * fails the build instead of shipping a site that half works. */
const base = process.env.VITE_BASE || '/subutai/';
if (!/^\/(?!\/)(.*\/)?$/.test(base)) {
  throw new Error(`VITE_BASE must start and end with "/", got "${base}"`);
}

/* R3 — TempoCNN (src/integrations/music/tempoCnnFlag.ts) is opt-in: its
 * deeptemp weights are CC BY-NC-SA (non-commercial). Without
 * VITE_TEMPOCNN=1 the net's code is compiled out (define → false) and this
 * plugin deletes the weights Vite copied from public/ into the output, so
 * a default dist/ contains neither TensorFlow.js nor models/deeptemp-*. */
function dropTempoCnnModels(enabled: boolean): Plugin {
  let outDir = 'dist';
  return {
    name: 'subutai-drop-tempocnn',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      if (enabled) return;
      const models = path.join(outDir, 'models');
      let entries: string[] = [];
      try {
        entries = readdirSync(models);
      } catch {
        return; // no models dir in this output
      }
      for (const name of entries) {
        if (name.startsWith('deeptemp')) rmSync(path.join(models, name), { recursive: true, force: true });
      }
      if (readdirSync(models).length === 0) rmSync(models, { recursive: true, force: true });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), 'VITE_'), ...process.env };
  const tempoCnn = env.VITE_TEMPOCNN === '1';
  return {
    plugins: [react(), cspPlugin(), dropTempoCnnModels(tempoCnn)],
    base,
    // R3 — without the net, @tensorflow/tfjs resolves to an empty module:
    // the essentia worker is a single IIFE, so a dead dynamic import of the
    // library would still be inlined into it.
    resolve: tempoCnn
      ? undefined
      : {
          alias: [
            {
              find: /^@tensorflow\/tfjs$/,
              replacement: fileURLToPath(new URL('./src/integrations/music/tfjsDisabled.ts', import.meta.url)),
            },
          ],
        },
    define: {
      __APP_VERSION__: JSON.stringify(version),
      __TEMPOCNN__: JSON.stringify(tempoCnn),
    },
  };
});

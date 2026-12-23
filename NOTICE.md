# Notice

Copyright (C) 2026 the Subutai authors (see the git history).

Subutai is free software under the GNU Affero General Public License,
version 3 (see [LICENSE](./LICENSE)). The name "Subutai" and the logo are not
covered by that license.

## Third-party components that ship with the app

| Component | License | Note |
|---|---|---|
| [essentia.js](https://mtg.github.io/essentia.js/) 0.1.x | AGPL-3.0 | Music Technology Group, Universitat Pompeu Fabra. This is the reason the whole app is AGPL-3.0: the combined work that is served to users has to be offered under the same license. |
| TempoCNN model weights, `public/models/deeptemp-k16-3/` | CC BY-NC-SA 4.0 | From the Essentia project (MTG), converted to TensorFlow.js. **Non-commercial.** MTG also offers a proprietary license on request, which is required for any commercial use of these weights. Attribution: Music Technology Group, Universitat Pompeu Fabra. Shipped only in a build made with `VITE_TEMPOCNN=1`; a default build leaves the weights out of `dist/`. |
| [TensorFlow.js](https://www.tensorflow.org/js) 4.x | Apache-2.0 | Only in a build made with `VITE_TEMPOCNN=1`. |
| [Firebase JS SDK](https://github.com/firebase/firebase-js-sdk) 12.x | Apache-2.0 | |
| [React](https://react.dev/) and ReactDOM 19.x | MIT | |
| [lucide-react](https://lucide.dev/) | ISC | |
| [Lora](https://github.com/cyrealtype/Lora-Cyrillic) (roman and italic) | OFL-1.1 | Latin variable files as published in `@fontsource-variable/lora`, unchanged. License: `src/assets/fonts/LORA-OFL.txt`. |
| "Subutai Display" | GUST Font License (LPPL) | [TeX Gyre Adventor](https://ctan.org/pkg/tex-gyre-adventor) Bold, cut to Latin and renamed by `scripts/fonts/build_display_font.py`. License: `src/assets/fonts/GUST-FONT-LICENSE.txt`. |

The license of the model weights is separate from the license of the source
code: the weights are data that the app loads at runtime, not part of the
program, and they keep their own terms.

## Services the app talks to

Firebase (anonymous sign-in and Firestore), Spotify (embedded player and oEmbed),
SoundCloud (embedded widget player and oEmbed), Audius (public API: track data
and the audio stream, played and beat-analysed in the page),
Deezer (tempo lookup), Twitch chat (read-only IRC), 7TV (emote images), Google
Fonts and Vercel Web Analytics (cookie-less page-view counts). They are used under their own terms and are not redistributed here.

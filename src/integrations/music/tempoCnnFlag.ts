/**
 * R3 — TempoCNN is opt-in at BUILD time.
 *
 * The deeptemp-k16 weights are CC BY-NC-SA 4.0 (non-commercial), so a
 * default build must not ship them. VITE_TEMPOCNN=1 turns the net on;
 * without it vite.config.ts defines __TEMPOCNN__ as false, the bundler
 * drops the TensorFlow.js import from the essentia worker, and the
 * build plugin removes public/models/deeptemp-* from dist/. Live BPM
 * then comes from essentia's RhythmExtractor2013 alone (the pre-M.28
 * behaviour). The typeof guard keeps vitest (which does not load
 * vite.config.ts) on the disabled path.
 */
export const TEMPOCNN_ENABLED: boolean = typeof __TEMPOCNN__ !== 'undefined' && __TEMPOCNN__;

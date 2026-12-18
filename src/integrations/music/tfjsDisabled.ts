/**
 * R3 — stands in for @tensorflow/tfjs in a build without VITE_TEMPOCNN=1
 * (vite.config.ts aliases the package here). The worker only reaches tfjs
 * behind TEMPOCNN_ENABLED, which is false in such a build, so nothing here
 * is ever called; the alias exists because the worker is bundled as one
 * IIFE and would otherwise inline the whole library (~1 MB) anyway.
 */
export {};

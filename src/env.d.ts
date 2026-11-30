/// <reference types="astro/client" />

/** Commit identifier embedded at build time by astro.config.mjs ('dev' if absent) */
declare const __COMMIT_SHA__: string;

/** The E2E copy's network (astro.config.mjs, FLOP_E2E_NETWORK). null in the production build (a literal, so no page script can set it), undefined in unit tests */
declare const __FLOP_E2E_NETWORK__: string | null | undefined;

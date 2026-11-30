// Entry point for zod. Tool files do not import zod directly; they take z from here.
// Under the CSP (script-src 'self'), new Function cannot be used. Turn off zod's speed-up probe (eval) so no violation report is emitted.
// This setting must be done before any schema is created. Going through here makes it independent of import order and of whether a schema is created at a module's top level.
import { z } from 'zod';

z.config({ jitless: true });

export { z };

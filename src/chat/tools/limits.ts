// Limits on tool result size and wait time. This is where the amount returned to the model is decided.

export const MAX_RESULTS = 5;
export const SNIPPET_CHARS = 280;
export const EXTRACT_CHARS = 1500;
/** Time after which a tool's GET is aborted */
export const TIMEOUT_MS = 8_000;

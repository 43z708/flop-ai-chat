// FLOP's inference gateway (OpenAI-compatible). This file is the entry point. Spec: docs/flop/endpoints.md.
// Layout: client (network), errors (failures), challenge (checking messages that may be signed), stream (SSE and <think>).
import { GENESIS } from '../chain';

export { GENESIS };
export { READ_TIMEOUT_MS, timeoutSignal, WRITE_TIMEOUT_MS } from '../timeout';
export { isSafeChallenge } from './challenge';
export {
  createGateway,
  ENROLL_POST_TIMEOUT_MS,
  ENROLL_PURPOSE,
  GATEWAY_URL,
  isModelId,
  type ChatTurn,
  type Enrollment,
  type LiveModel,
  type ModelInfo,
  type OfferResult,
} from './client';
export {
  EnrollUncertainError,
  errorFromBody,
  GATEWAY_TIMEOUT_MS,
  GatewayError,
  isGatewayTimeout,
  isRateLimited,
  isUpstreamRefusal,
  refusalReasonOf,
  upstreamText,
  type RefusalReason,
  isNoAdmittedMiner,
  streamErrorOf,
} from './errors';
export { readChatStream, splitThinking, sseData, type StreamResult } from './stream';

import { describe, expect, it } from 'vitest';
import { GatewayError } from '../src/lib/flop/gateway';
import { isRateLimited, isUpstreamRefusal, refusalReasonOf, upstreamText } from '../src/lib/flop/gateway/errors';
import { creditsCheck } from '../src/chat/failure';
import { classifySendError } from '../src/chat/send-failure';
import { endedReason } from '../src/chat/allowance';
import { errorFromBody, plainText, streamErrorOf } from '../src/lib/flop/gateway/errors';

describe('classifying what the gateway answered', () => {
  const standing = new GatewayError(
    503,
    'provider_error',
    'Error: no valid miner-signed standing offer for consented channel opening',
  );
  it('429 is the rate limit and is not an upstream refusal', () => {
    const e = new GatewayError(429, 'rate_limited', 'slow down');
    expect(isRateLimited(e)).toBe(true);
    expect(isUpstreamRefusal(e)).toBe(false);
  });
  it('a 5xx is an upstream refusal, except the 524 timeout and "no admitted miner"', () => {
    expect(isUpstreamRefusal(standing)).toBe(true);
    expect(isUpstreamRefusal(new GatewayError(502, 'bad_gateway', ''))).toBe(true);
    expect(isUpstreamRefusal(new GatewayError(524, 'http_524', 'error code: 524'))).toBe(false);
    expect(isUpstreamRefusal(new GatewayError(400, 'bad_request', ''))).toBe(false);
    expect(isUpstreamRefusal(new Error('x'))).toBe(false);
  });
  it('known shapes get a reason, matched on code and message text only', () => {
    expect(refusalReasonOf(standing)).toBe('standingOffer');
    expect(refusalReasonOf(new GatewayError(503, 'overloaded', 'x'))).toBe('overloaded');
    expect(refusalReasonOf(new GatewayError(503, 'x', 'BrokerOverloadedError: gateway channel pool is full'))).toBe(
      'overloaded',
    );
    expect(refusalReasonOf(new GatewayError(503, 'model_feed_unavailable', ''))).toBe('modelFeed');
    expect(refusalReasonOf(new GatewayError(503, 'something_new', 'unseen'))).toBe('other');
  });
  it('the text for display is cut to a safe length', () => {
    const t = upstreamText(new GatewayError(503, 'c'.repeat(500), 'm'.repeat(5000)));
    expect(t.code.length).toBeLessThanOrEqual(80);
    expect(t.message.length).toBeLessThanOrEqual(300);
    expect(t.status).toBe(503);
  });
});

describe('measuring the credits around a failed send', () => {
  it('same, less, and unknown (never a fixed "not used")', () => {
    expect(creditsCheck(20000, 20000, 5)).toEqual({ kind: 'same', at: 5 });
    expect(creditsCheck(20000, 19000, 5)).toEqual({ kind: 'less', at: 5, spent: 1000 });
    expect(creditsCheck(undefined, 20000, 5)).toEqual({ kind: 'unknown', at: 5 });
    expect(creditsCheck(20000, undefined, 5)).toEqual({ kind: 'unknown', at: 5 });
    // An amount that went up is not something we can explain
    expect(creditsCheck(100, 200, 5)).toEqual({ kind: 'unknown', at: 5 });
  });
});

describe('reading untrusted error bodies', () => {
  const weird = [
    '{"error":{"code":503}}',
    '{"error":{"code":null,"message":{"a":1}}}',
    '{"error":"busy","reason":{}}',
    '{"error":["x"]}',
    '{"error":null}',
    'null',
    '[]',
    '"text"',
    '{"error":{"code":"x","message":["y"]},"retry_after":"soon"}',
  ];
  it.each(weird)('%s never throws and gives text fields', (body) => {
    const e = errorFromBody(503, body);
    expect(typeof e.code).toBe('string');
    expect(typeof e.message).toBe('string');
    expect(() => upstreamText(e)).not.toThrow();
    expect(() => refusalReasonOf(e)).not.toThrow();
    expect(() => endedReason(e)).not.toThrow();
    expect(() => classifySendError(e, 0)).not.toThrow();
  });
  it('a GatewayError built with a code that is not a string still has a string code', () => {
    const e = new GatewayError(503, 503 as unknown as string, {} as unknown as string);
    expect(e.code).toBe('http_503');
    expect(() => refusalReasonOf(e)).not.toThrow();
  });
  it('reads both documented shapes: ErrorResponse and the inference error object', () => {
    const a = errorFromBody(400, '{"error":"invalid_request","message":"bad field","details":{"x":1}}');
    expect([a.code, a.message]).toEqual(['invalid_request', 'bad field']);
    const b = errorFromBody(503, '{"error":{"code":"provider_error","message":"m","type":"t"}}');
    expect([b.code, b.message]).toEqual(['provider_error', 'm']);
  });
  it('takes the wait from retry_after in the body (the Retry-After header cannot be read), with a ceiling', () => {
    expect(errorFromBody(503, '{"error":{"code":"x","message":"m"},"retry_after":42}').retryAfterSeconds).toBe(42);
    expect(errorFromBody(503, '{"error":"x","retry_after":999999}').retryAfterSeconds).toBe(3600);
    expect(errorFromBody(503, '{"error":"x","retry_after":-1}').retryAfterSeconds).toBeUndefined();
    expect(errorFromBody(503, '{"error":"x","retry_after":"7"}').retryAfterSeconds).toBeUndefined();
    // The header wins when it is readable
    expect(errorFromBody(429, '{"error":"x","retry_after":42}', '5').retryAfterSeconds).toBe(5);
  });
  it('a failure in the middle of a stream keeps its code, message and retry_after, in either shape', () => {
    const a = streamErrorOf({ error: { code: 'provider_error', message: 'm', type: 't' }, retry_after: 9 });
    expect([a?.status, a?.code, a?.message, a?.retryAfterSeconds]).toEqual([200, 'provider_error', 'm', 9]);
    const b = streamErrorOf({ error: 'ephemeral_session_expired', message: 'gone' });
    expect([b?.code, b?.message]).toEqual(['ephemeral_session_expired', 'gone']);
    expect(streamErrorOf({ error: { code: 7, message: null } as unknown as string })?.code).toBe('stream_error');
  });
  it('control and bidirectional-control characters are removed from the text shown, line breaks stay', () => {
    expect(plainText('a\u202Eb\u0007c\u200Bd\r\ne\nf')).toBe('abcd\ne\nf');
    const e = new GatewayError(503, 'co\u202Ede', 'mes\u0000sage\nline');
    expect(upstreamText(e)).toMatchObject({ code: 'code', message: 'message\nline' });
  });
});

describe('how a failed send is explained', () => {
  const standing = new GatewayError(
    503,
    'provider_error',
    'no valid miner-signed standing offer for consented channel opening',
  );
  const key = (e: unknown, ms = 0) => {
    const c = classifySendError(e, ms);
    return c === 'confirm' ? c : c.key;
  };
  it('a long silence or a dropped connection is never called FLOP’s error; a 524 answer is', () => {
    const silent = classifySendError(new DOMException('idle', 'TimeoutError'), 0);
    expect(silent).toMatchObject({ key: 'chat.errTimeout' });
    expect(silent).not.toHaveProperty('fromFlop');
    const dropped = classifySendError(new TypeError('Failed to fetch'), 120_000);
    expect(dropped).toMatchObject({ key: 'chat.errTimeout' });
    expect(dropped).not.toHaveProperty('fromFlop');
    expect(classifySendError(new GatewayError(524, 'http_524', 'error code: 524'), 0)).toMatchObject({
      key: 'chat.errTimeout',
      fromFlop: true,
    });
  });
  it('a 429 is the send limit only when its own words say so; otherwise it is "busy" (the spec calls it Overloaded)', () => {
    expect(classifySendError(new GatewayError(429, 'rate_limited', 'slow down'), 0)).toMatchObject({
      key: 'chat.errLimit',
      retryAfterSeconds: 60,
    });
    const busy = classifySendError(new GatewayError(429, 'http_429', 'Overloaded'), 0);
    expect(busy).toMatchObject({ key: 'chat.errOverloaded', fromFlop: true, retryAfterSeconds: 60 });
    expect(busy).toHaveProperty('refusal');
    // The wait from the answer is used when there is one
    expect(classifySendError(new GatewayError(429, 'x', 'Overloaded', 7), 0)).toMatchObject({ retryAfterSeconds: 7 });
  });
  it('404 and 400 are said as what they are, with the original text kept', () => {
    expect(classifySendError(new GatewayError(404, 'http_404', 'Exact model slug is not advertised'), 0)).toMatchObject(
      {
        key: 'chat.errNotListed',
        refusal: { status: 404 },
      },
    );
    const bad = classifySendError(new GatewayError(400, 'bad_request', 'x'), 0);
    expect(bad).toMatchObject({ key: 'chat.errBadRequest' });
    expect(bad).not.toHaveProperty('fromFlop');
  });
  it('credential problems wait for a read of the credits before anything is said', () => {
    for (const s of [401, 402, 403]) expect(key(new GatewayError(s, 'whatever', ''))).toBe('confirm');
    expect(key(new GatewayError(200, 'ephemeral_session_expired', ''))).toBe('confirm');
  });
  it('an error in the middle of a stream is treated like a refusal', () => {
    expect(key(new GatewayError(200, 'provider_error', 'm'))).toBe('chat.errRejected');
  });
  it('the reported refusal keeps its reason and the original text', () => {
    expect(classifySendError(standing, 0)).toMatchObject({
      key: 'chat.errRejected',
      refusal: { reasonKey: 'chat.reason.standingOffer', status: 503, code: 'provider_error' },
    });
  });
});

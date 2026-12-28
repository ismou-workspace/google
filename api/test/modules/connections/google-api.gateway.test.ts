import { HTTPException } from 'hono/http-exception';
import { describe, expect, it } from 'vitest';
import { createGoogleApiGateway } from '../../../src/modules/connections/google-api.gateway';

const gatewayAnswering = (responses: Response[]) => {
  let asked = 0;
  const gateway = createGoogleApiGateway({
    connectionService: { accessToken: async () => 'token' },
    rateLimitDelaysMs: [0, 0],
    fetch: (async () => {
      asked += 1;
      return responses.shift() ?? Response.json({ ok: true });
    }) as typeof fetch,
  });
  return { gateway, asked: () => asked };
};

const slow = () => Response.json({ error: { code: 429 } }, { status: 429 });
const limited = () =>
  Response.json(
    { error: { code: 403, errors: [{ reason: 'userRateLimitExceeded' }] } },
    { status: 403 },
  );

describe('Google asking to slow down', () => {
  it('is asked again twice', async () => {
    const test = gatewayAnswering([slow(), limited()]);

    expect(await test.gateway.request('ada', 'https://www.googleapis.com/x')).toEqual({
      body: { ok: true },
    });
    expect(test.asked()).toBe(3);
  });

  it('answers 502 when it keeps asking', async () => {
    const test = gatewayAnswering([slow(), slow(), slow()]);

    const failure = await test.gateway
      .request('ada', 'https://www.googleapis.com/x')
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HTTPException);
    expect((failure as HTTPException).status).toBe(502);
    expect(test.asked()).toBe(3);
  });

  it('passes another refusal on', async () => {
    const test = gatewayAnswering([Response.json({ error: {} }, { status: 403 })]);

    const failure = await test.gateway
      .request('ada', 'https://www.googleapis.com/x')
      .catch((error: unknown) => error);

    expect((failure as HTTPException).status).toBe(403);
    expect(test.asked()).toBe(1);
  });
});

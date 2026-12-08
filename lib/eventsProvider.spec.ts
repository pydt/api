import 'reflect-metadata';
import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { EventsProvider } from './eventsProvider';
import { pydtLogger } from './logging';

describe('EventsProvider', () => {
  const savedEnv = { ...process.env };
  const savedFetch = globalThis.fetch;
  let calls: { url: string; init: RequestInit }[];
  let status: number;

  beforeEach(() => {
    process.env.EVENTS_PUBLISH_HOST = 'abc.appsync-api.us-east-1.amazonaws.com';
    process.env.AWS_ACCESS_KEY_ID = 'AKIDEXAMPLE';
    process.env.AWS_SECRET_ACCESS_KEY = 'secret';
    calls = [];
    status = 200;
    globalThis.fetch = ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(new Response('{}', { status }));
    }) as typeof fetch;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    globalThis.fetch = savedFetch;
  });

  it("publishes a signed event to each user's channel", async () => {
    await new EventsProvider().notifyUsers(['1', '2'], { type: 'newturn', gameId: 'g1' });

    expect(calls.map(x => x.url)).to.deep.equal([
      'https://abc.appsync-api.us-east-1.amazonaws.com/event',
      'https://abc.appsync-api.us-east-1.amazonaws.com/event'
    ]);
    expect(JSON.parse(calls[0].init.body as string)).to.deep.equal({
      channel: '/users/1',
      events: ['{"type":"newturn","gameId":"g1"}']
    });
    expect(JSON.parse(calls[1].init.body as string).channel).to.equal('/users/2');

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.authorization).to.match(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/appsync\/aws4_request/
    );
    expect(headers['x-amz-date']).to.match(/^\d{8}T\d{6}Z$/);
    expect(Object.keys(headers).map(x => x.toLowerCase())).not.to.include('host');
  });

  it('logs a failed publish instead of throwing, and still tries the other users', async () => {
    status = 401;
    const errors: string[] = [];
    const savedError = pydtLogger.error;
    // Keep it off Rollbar (not configured in tests)
    pydtLogger.error = message => {
      errors.push(String(message));
    };

    try {
      await new EventsProvider().notifyUsers(['1', '2'], { type: 'newmessage', gameId: 'g1' });
    } finally {
      pydtLogger.error = savedError;
    }

    expect(calls).to.have.length(2);
    expect(errors).to.deep.equal([
      "Couldn't publish newmessage event for 1",
      "Couldn't publish newmessage event for 2"
    ]);
  });

  it('does nothing when no Events API is configured (local, tests)', async () => {
    delete process.env.EVENTS_PUBLISH_HOST;

    await new EventsProvider().notifyUsers(['1'], { type: 'newturn', gameId: 'g1' });

    expect(calls).to.have.length(0);
  });
});

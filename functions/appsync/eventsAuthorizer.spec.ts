import 'reflect-metadata';
import { expect } from 'chai';
import { before, describe, it } from 'mocha';
import { JwtUtil } from '../../lib/auth/jwtUtil';
import { PrivateUserDataRepository } from '../../lib/dynamoose/privateUserDataRepository';
import { iocContainer } from '../../lib/ioc';
import { PrivateUserData } from '../../lib/models';
import {
  AUTHORIZER_TTL_SECONDS,
  EventsAuthorizer,
  EventsAuthorizerEvent
} from './eventsAuthorizer';

// validateNonce looks the user up in the container; every user's current nonce is 3
const fakePudRepo = {
  get: (steamId: string) => Promise.resolve({ steamId, tokenNonce: 3 } as PrivateUserData)
};

const run = (
  token: string,
  operation: EventsAuthorizerEvent['requestContext']['operation'],
  channel: string | null = null
) =>
  new EventsAuthorizer().execute({
    authorizationToken: token,
    requestContext: {
      apiId: 'api',
      accountId: '1',
      requestId: 'r',
      operation,
      channelNamespaceName: channel ? 'users' : null,
      channel
    }
  });

describe('EventsAuthorizer', () => {
  before(() => {
    process.env.JWT_SECRET = 'test-secret';

    if (iocContainer.isBound(PrivateUserDataRepository)) {
      iocContainer.unbind(PrivateUserDataRepository);
    }

    iocContainer
      .bind(PrivateUserDataRepository)
      .toConstantValue(fakePudRepo as unknown as PrivateUserDataRepository);
  });

  const tokenFor = (steamId: string, nonce = 3) => JwtUtil.createToken({ steamId, nonce });

  it('lets a valid token connect', async () => {
    expect(await run(tokenFor('111'), 'EVENT_CONNECT')).to.deep.equal({
      isAuthorized: true,
      ttlOverride: AUTHORIZER_TTL_SECONDS
    });
  });

  it('lets a user subscribe to their own channel, with or without the leading slash', async () => {
    expect((await run(tokenFor('222'), 'EVENT_SUBSCRIBE', '/users/222')).isAuthorized).to.equal(
      true
    );
    expect((await run(tokenFor('222'), 'EVENT_SUBSCRIBE', 'users/222')).isAuthorized).to.equal(
      true
    );
  });

  it("denies subscribing to someone else's channel or a wildcard", async () => {
    expect((await run(tokenFor('333'), 'EVENT_SUBSCRIBE', '/users/444')).isAuthorized).to.equal(
      false
    );
    expect((await run(tokenFor('333'), 'EVENT_SUBSCRIBE', '/users/*')).isAuthorized).to.equal(
      false
    );
    expect((await run(tokenFor('333'), 'EVENT_SUBSCRIBE', '/users/333/*')).isAuthorized).to.equal(
      false
    );
  });

  it('never allows publishing', async () => {
    expect((await run(tokenFor('555'), 'EVENT_PUBLISH', '/users/555')).isAuthorized).to.equal(
      false
    );
  });

  it("denies a logged-out token (old nonce) and doesn't cache it", async () => {
    expect(await run(tokenFor('666', 2), 'EVENT_CONNECT')).to.deep.equal({
      isAuthorized: false,
      ttlOverride: 0
    });
  });

  it('denies a garbage or wrongly signed token', async () => {
    expect((await run('not-a-token', 'EVENT_CONNECT')).isAuthorized).to.equal(false);
    expect((await run('', 'EVENT_CONNECT')).isAuthorized).to.equal(false);
  });
});

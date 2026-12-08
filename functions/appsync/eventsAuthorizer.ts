import { injectable } from 'inversify';
import { validateNonce } from '../../lib/auth/expressAuthentication';
import { JwtUtil } from '../../lib/auth/jwtUtil';
import { userChannel } from '../../lib/eventsProvider';
import { loggingHandler, pydtLogger } from '../../lib/logging';

// What AppSync Events sends a Lambda authorizer
export interface EventsAuthorizerEvent {
  authorizationToken: string;
  requestContext: {
    apiId: string;
    accountId: string;
    requestId: string;
    operation: 'EVENT_CONNECT' | 'EVENT_SUBSCRIBE' | 'EVENT_PUBLISH';
    channelNamespaceName: string | null;
    channel: string | null;
  };
}

export interface EventsAuthorizerResult {
  isAuthorized: boolean;
  ttlOverride?: number;
}

// AppSync caches a result per token, operation and channel. Logging out elsewhere bumps the nonce,
// so a stale token can keep its connection for up to this long.
export const AUTHORIZER_TTL_SECONDS = 300;

export const handler = loggingHandler(
  async (event: EventsAuthorizerEvent, context, iocContainer) => {
    const authorizer = iocContainer.resolve(EventsAuthorizer);
    return await authorizer.execute(event);
  }
);

// The desktop client connects with its PYDT token and may only subscribe to its own user channel.
// Publishing is IAM only (the api), so it's never allowed here.
@injectable()
export class EventsAuthorizer {
  public async execute(event: EventsAuthorizerEvent): Promise<EventsAuthorizerResult> {
    const { operation, channel } = event.requestContext;

    try {
      const data = JwtUtil.parseToken(event.authorizationToken);
      await validateNonce(data);

      const allowed =
        operation === 'EVENT_CONNECT' ||
        (operation === 'EVENT_SUBSCRIBE' &&
          normalizeChannel(channel) === userChannel(data.steamId));

      if (!allowed) {
        pydtLogger.info(`Denied ${operation} on ${channel} for ${data.steamId}`);
      }

      return { isAuthorized: allowed, ttlOverride: AUTHORIZER_TTL_SECONDS };
    } catch {
      // Bad, expired or logged-out token: just unauthorized, like the REST api's 401
      return { isAuthorized: false, ttlOverride: 0 };
    }
  }
}

// The leading slash is optional in channel names
const normalizeChannel = (channel: string | null) =>
  channel ? `/${channel.replace(/^\/+/, '').replace(/\/+$/, '')}` : '';

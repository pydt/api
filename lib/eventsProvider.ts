import { defaultProvider } from '@aws-sdk/credential-provider-node';
import { SignatureV4 } from '@smithy/signature-v4';
import { createHash, createHmac, Hash, Hmac } from 'crypto';
import { Config } from './config';
import { provideSingleton } from './ioc';
import { pydtLogger } from './logging';
import { tracedFetch } from './xray';

export const EVENTS_PROVIDER_SYMBOL = Symbol('IEventsProvider');

// What the desktop client gets on its /users/<steamId> channel. It reloads its games on any event;
// the type and gameId are there so it can be smarter later.
export interface ClientEvent {
  type: 'newturn' | 'newmessage';
  gameId: string;
}

export const userChannel = (steamId: string) => `/users/${steamId}`;

export interface IEventsProvider {
  notifyUsers(steamIds: string[], event: ClientEvent): Promise<void>;
}

// SHA-256 for the SigV4 signer, from Node's crypto (the signer takes a Hash constructor)
class Sha256 {
  private hash: Hash | Hmac;

  constructor(secret?: string | Uint8Array) {
    this.hash = secret ? createHmac('sha256', secret) : createHash('sha256');
  }

  update(data: string | Uint8Array) {
    this.hash.update(data);
  }

  digest() {
    return Promise.resolve(new Uint8Array(this.hash.digest()));
  }
}

// Publishes to the AppSync Events API over HTTP, signed with the Lambda's own IAM role
// (the API's publish auth mode is AWS_IAM; clients can only subscribe).
@provideSingleton(EVENTS_PROVIDER_SYMBOL)
export class EventsProvider implements IEventsProvider {
  private signer = new SignatureV4({
    service: 'appsync',
    region: Config.region,
    credentials: defaultProvider(),
    sha256: Sha256
  });

  public async notifyUsers(steamIds: string[], event: ClientEvent) {
    if (!Config.eventsPublishHost) {
      return;
    }

    // One channel per request, so one publish per user
    for (const steamId of steamIds) {
      try {
        await this.publish(userChannel(steamId), event);
      } catch (err) {
        // The client also polls, so a missed event only delays an update. Don't fail the notification.
        pydtLogger.error(`Couldn't publish ${event.type} event for ${steamId}`, err);
      }
    }
  }

  private async publish(channel: string, event: ClientEvent) {
    const body = JSON.stringify({ channel, events: [JSON.stringify(event)] });

    const signed = await this.signer.sign({
      method: 'POST',
      protocol: 'https:',
      hostname: Config.eventsPublishHost,
      path: '/event',
      headers: {
        host: Config.eventsPublishHost,
        'content-type': 'application/json'
      },
      body
    });

    // fetch sets Host itself (and won't take it as a header); it's the same host that was signed
    const headers = Object.fromEntries(
      Object.entries(signed.headers).filter(([name]) => name.toLowerCase() !== 'host')
    );

    const resp = await tracedFetch(`https://${Config.eventsPublishHost}/event`, {
      method: 'POST',
      headers,
      body
    });

    if (!resp.ok) {
      throw new Error(`AppSync publish failed: ${resp.status} ${await resp.text()}`);
    }
  }
}

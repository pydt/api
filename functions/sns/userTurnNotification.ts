import { injectable } from 'inversify';
import * as isUrl from 'is-url';
import { Config } from '../../lib/config';
import { GAME_REPOSITORY_SYMBOL, IGameRepository } from '../../lib/dynamoose/gameRepository';
import {
  IPrivateUserDataRepository,
  PRIVATE_USER_DATA_REPOSITORY_SYMBOL
} from '../../lib/dynamoose/privateUserDataRepository';
import { IUserRepository, USER_REPOSITORY_SYMBOL } from '../../lib/dynamoose/userRepository';
import { ISesProvider, SES_PROVIDER_SYMBOL } from '../../lib/email/sesProvider';
import { HTTP_REQUEST_PROVIDER_SYMBOL, IHttpRequestProvider } from '../../lib/httpRequestProvider';
import { inject } from '../../lib/ioc';
import { EVENTS_PROVIDER_SYMBOL, IEventsProvider } from '../../lib/eventsProvider';
import { IIotProvider, IOT_PROVIDER_SYMBOL } from '../../lib/iotProvider';
import { loggingHandler, pydtLogger } from '../../lib/logging';
import { UserGameCacheUpdatedPayload } from '../../lib/models/sns';
import { PYDT_METADATA } from '../../lib/metadata/metadata';
import { IWebPushProvider, WEB_PUSH_PROVIDER_SYMBOL } from '../../lib/webPushProvider';
import { isDiscordWebhook } from '../../lib/util/webhookUtil';

export const handler = loggingHandler(async (event, context, iocContainer) => {
  const utn = iocContainer.resolve(UserTurnNotification);
  await utn.execute(JSON.parse(event.Records[0].Sns.Message));
});

@injectable()
export class UserTurnNotification {
  constructor(
    @inject(GAME_REPOSITORY_SYMBOL) private gameRepository: IGameRepository,
    @inject(USER_REPOSITORY_SYMBOL) private userRepository: IUserRepository,
    @inject(PRIVATE_USER_DATA_REPOSITORY_SYMBOL) private pudRepository: IPrivateUserDataRepository,
    @inject(IOT_PROVIDER_SYMBOL) private iot: IIotProvider,
    @inject(SES_PROVIDER_SYMBOL) private ses: ISesProvider,
    @inject(HTTP_REQUEST_PROVIDER_SYMBOL) private http: IHttpRequestProvider,
    @inject(EVENTS_PROVIDER_SYMBOL) private events: IEventsProvider,
    @inject(WEB_PUSH_PROVIDER_SYMBOL) private wp: IWebPushProvider
  ) {}

  public async execute(payload: UserGameCacheUpdatedPayload) {
    const game = await this.gameRepository.get(payload.gameId, true);

    if (!game || !game.inProgress || game.completed) {
      return;
    }

    const user = await this.userRepository.get(game.currentPlayerSteamId);
    const pud = await this.pudRepository.get(game.currentPlayerSteamId);
    let updatePud = false;

    if (payload.newTurn) {
      // A distinct label matters: mail apps thread an identical subject into the real turn's email,
      // so congress turns looked like they never sent one (forum #11220)
      const roundLabel = (game.flags || []).includes('CIV6_CONGRESS_TURN')
        ? `Round ${game.round}, World Congress`
        : `Round ${game.round}`;

      if (!user.vacationMode) {
        const webhooks = [game.webhookUrl, pud.webhookUrl].filter(Boolean);

        for (const webhook of webhooks) {
          if (isUrl(webhook)) {
            try {
              const currentPlayer = game.players.find(x => x.steamId === game.currentPlayerSteamId);
              const gameData = PYDT_METADATA.civGames.find(x => x.id === game.gameType);
              const leader = gameData.leaders.find(x => x.leaderKey === currentPlayer.civType);

              const text = `It's ${user.displayName}'s turn in ${game.displayName} (${roundLabel})`;
              const discord = isDiscordWebhook(webhook);

              await this.http.fetch(
                webhook,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  signal: AbortSignal.timeout(5000),
                  body: JSON.stringify({
                    gameName: game.displayName,
                    userName: user.displayName,
                    round: game.round,
                    civName: leader ? leader.civDisplayName : null,
                    leaderName: leader ? leader.leaderDisplayName : null,
                    // Duplicate "play by cloud" format
                    value1: game.displayName,
                    value2: user.displayName,
                    value3: game.round,
                    // Discord webhook "content" field. On Discord, ping the player if they set their
                    // Discord user ID (forum #7346).
                    content:
                      discord && pud.discordUserId ? `<@${pud.discordUserId}> ${text}` : text,
                    // SteamId field included for use in custom webhooks
                    steamId: user.steamId,
                    // For custom webhooks/bots that want to mention the player themselves
                    discordUserId: pud.discordUserId || undefined,
                    // Only ever ping the player: without this, a game or player name containing
                    // @everyone or @here would ping the whole Discord server
                    allowed_mentions: discord
                      ? { parse: [], users: pud.discordUserId ? [pud.discordUserId] : [] }
                      : undefined
                  })
                },
                true
              );
            } catch (e) {
              pydtLogger.info('Error sending webhook to ' + webhook, e);
            }
          }
        }

        for (const wps of [...(pud.webPushSubscriptions || [])]) {
          try {
            await this.wp.sendNotification(wps, game);
          } catch (err) {
            // 404/410 mean the browser dropped the subscription: expected, just
            // remove it. Anything else is worth hearing about.
            const statusCode = (err as { statusCode?: number })?.statusCode;

            if (statusCode === 404 || statusCode === 410) {
              pydtLogger.info(`webpush subscription expired (${statusCode}), removing it`);
            } else {
              pydtLogger.error('webpush failed', err);
            }

            pud.webPushSubscriptions = pud.webPushSubscriptions.filter(x => x !== wps);
            updatePud = true;
          }
        }

        if (pud.emailAddress && pud.newTurnEmails) {
          await this.ses.sendEmail(
            `PLAY YOUR DAMN TURN in ${game.displayName} (${roundLabel})`,
            'PLAY YOUR DAMN TURN!',
            `It's your turn in ${game.displayName}.  You should be able to play your turn in the client, or go here to download the save file: ${Config.webUrl}/game/${game.gameId}.<br /><br />
            <strong><a href="https://discourse.playyourdamnturn.com/t/how-to-play-your-damn-turn/8723">If you need help playing your turn, click here!</a></strong>`,
            pud.emailAddress
          );
        }

        await this.events.notifyUsers([user.steamId], { type: 'newturn', gameId: game.gameId });
        // Old clients (before AppSync) still listen on IoT
        await this.iot.notifyUserClient(user);

        if (updatePud) {
          this.pudRepository.saveVersioned(pud);
        }
      }
    } else {
      // Notify all users in game...
      for (const player of game.players) {
        if (player.steamId && !player.hasSurrendered) {
          await this.iot.notifyUserClient(player);
        }
      }

      await this.events.notifyUsers(
        game.players.filter(x => x.steamId && !x.hasSurrendered).map(x => x.steamId),
        { type: 'newmessage', gameId: game.gameId }
      );
    }
  }
}

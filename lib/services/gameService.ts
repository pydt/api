import { ISesProvider, SES_PROVIDER_SYMBOL } from '../../lib/email/sesProvider';
import { DISCOURSE_PROVIDER_SYMBOL, IDiscourseProvider } from '../discourseProvider';
import { GAME_REPOSITORY_SYMBOL, IGameRepository } from '../dynamoose/gameRepository';
import { IUserRepository, USER_REPOSITORY_SYMBOL } from '../dynamoose/userRepository';
import { inject, provideSingleton } from '../ioc';
import { Game } from '../models';
import { UserUtil } from '../util/userUtil';
import { IUserGameCacheService, USER_GAME_CACHE_SERVICE_SYMBOL } from './userGameCacheService';
import {
  PRIVATE_USER_DATA_REPOSITORY_SYMBOL,
  IPrivateUserDataRepository
} from '../dynamoose/privateUserDataRepository';

export const GAME_SERVICE_SYMBOL = Symbol('IGameService');

export interface IGameService {
  deleteGame(game: Game, steamId: string): Promise<void>;
}

@provideSingleton(GAME_SERVICE_SYMBOL)
export class GameService implements IGameService {
  constructor(
    @inject(USER_REPOSITORY_SYMBOL) private userRepository: IUserRepository,
    @inject(PRIVATE_USER_DATA_REPOSITORY_SYMBOL) private pudRepository: IPrivateUserDataRepository,
    @inject(GAME_REPOSITORY_SYMBOL) private gameRepository: IGameRepository,
    @inject(SES_PROVIDER_SYMBOL) private ses: ISesProvider,
    @inject(DISCOURSE_PROVIDER_SYMBOL) private discourse: IDiscourseProvider,
    @inject(USER_GAME_CACHE_SERVICE_SYMBOL) private userGameCacheService: IUserGameCacheService
  ) {}

  public async deleteGame(game: Game, steamId: string) {
    const users = await this.userRepository.getUsersForGame(game);
    const puds = await this.pudRepository.getUserDataForGame(game);
    const promises = [];

    promises.push(this.gameRepository.delete(game.gameId));

    for (const curUser of users) {
      UserUtil.removeUserFromGame(curUser, game, false);
      promises.push(this.userRepository.saveVersioned(curUser));
      const pud = puds.find(x => x.steamId === curUser.steamId);

      if (pud.emailAddress && (!steamId || curUser.steamId !== steamId)) {
        let message = `A game that you have recently joined (<b>${game.displayName}</b>) has been deleted`;

        if (!steamId) {
          message += ` because it took too long to start. :(`;
        } else {
          message += ` by it's creator. :(`;
        }

        promises.push(
          this.ses.sendEmail('Game Deleted', 'Game Deleted', message, pud.emailAddress)
        );
      }
    }

    promises.push(this.discourse.deleteGameTopic(game));

    await Promise.all(promises);

    // The game is gone from everyone's active list now; rebuild their client game caches so it drops off there too.
    await this.userGameCacheService.updateUsers(users);
  }
}

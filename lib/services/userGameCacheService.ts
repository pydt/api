import { compact, concat, flatMap, uniq } from 'lodash';
import { Config } from '../config';
import { GAME_REPOSITORY_SYMBOL, IGameRepository } from '../dynamoose/gameRepository';
import { IUserRepository, USER_REPOSITORY_SYMBOL } from '../dynamoose/userRepository';
import { inject, provideSingleton } from '../ioc';
import { Game, User } from '../models';
import { IS3Provider, S3_PROVIDER_SYMBOL } from '../s3Provider';
import { GameUtil } from '../util/gameUtil';
import { UserUtil } from '../util/userUtil';

export const USER_GAME_CACHE_SERVICE_SYMBOL = Symbol('IUserGameCacheService');

export interface IUserGameCacheService {
  updateUsers(users: User[]): Promise<void>;
}

// Rebuilds each user's public gameCache.json in S3 (what the desktop client polls) from their active games.
@provideSingleton(USER_GAME_CACHE_SERVICE_SYMBOL)
export class UserGameCacheService implements IUserGameCacheService {
  constructor(
    @inject(GAME_REPOSITORY_SYMBOL) private gameRepository: IGameRepository,
    @inject(USER_REPOSITORY_SYMBOL) private userRepository: IUserRepository,
    @inject(S3_PROVIDER_SYMBOL) private s3: IS3Provider
  ) {}

  public async updateUsers(users: User[]): Promise<void> {
    const gameIds = compact(uniq(concat(flatMap(users, 'activeGameIds') as string[])));
    const games = await this.gameRepository.batchGet(gameIds, true);
    await Promise.all(
      users.map(user => {
        return this.updateUser(user, games);
      })
    );
  }

  private async updateUser(user: User, games: Game[]): Promise<void> {
    const result: Game[] = [];
    let updateUser = false;

    for (const game of games) {
      if (game.players.some(x => x.steamId === user.steamId && !x.hasSurrendered)) {
        // Player in game
        result.push(game);
      } else {
        // Player not in game, validate active game list
        if ((user.activeGameIds || []).includes(game.gameId)) {
          UserUtil.removeUserFromGame(user, game, true);
          updateUser = true;
        }
      }
    }

    if (updateUser) {
      await this.userRepository.saveVersioned(user);
    }

    await this.s3.putObject(
      {
        Bucket: Config.resourcePrefix + 'saves',
        Key: UserUtil.createS3GameCacheKey(user.steamId)
      },
      // This file is public (anyone who knows a steamId can read it), so always write the
      // anonymous view: no webhook URLs or password hashes, even for games this user admins.
      JSON.stringify(result, GameUtil.jsonReplacerForViewer(undefined)),
      true
    );
  }
}

import { injectable } from 'inversify';
import { GAME_REPOSITORY_SYMBOL, IGameRepository } from '../../lib/dynamoose/gameRepository';
import { IUserRepository, USER_REPOSITORY_SYMBOL } from '../../lib/dynamoose/userRepository';
import { inject } from '../../lib/ioc';
import { loggingHandler } from '../../lib/logging';
import { SNS_MESSAGES } from '../../lib/models/sns';
import {
  IUserGameCacheService,
  USER_GAME_CACHE_SERVICE_SYMBOL
} from '../../lib/services/userGameCacheService';
import { ISnsProvider, SNS_PROVIDER_SYMBOL } from '../../lib/snsProvider';

export const handler = loggingHandler(async (event, context, iocContainer) => {
  const uugc = iocContainer.resolve(UpdateUserGameCache);
  const snsRecord = event.Records[0].Sns;
  await uugc.execute(snsRecord.Subject, snsRecord.Message);
});

@injectable()
export class UpdateUserGameCache {
  constructor(
    @inject(GAME_REPOSITORY_SYMBOL) private gameRepository: IGameRepository,
    @inject(USER_REPOSITORY_SYMBOL) private userRepository: IUserRepository,
    @inject(USER_GAME_CACHE_SERVICE_SYMBOL) private userGameCacheService: IUserGameCacheService,
    @inject(SNS_PROVIDER_SYMBOL) private sns: ISnsProvider
  ) {}

  public async execute(subject: string, gameId: string) {
    const game = await this.gameRepository.get(gameId, true);

    if (!game || !game.inProgress) {
      return;
    }

    // Consistent, so a player who was just taken out of the game doesn't look like they're still in it
    const users = await this.userRepository.getUsersForGame(game, true);

    if (!users || !users.length) {
      return;
    }

    await this.userGameCacheService.updateUsers(users);

    await this.sns.userGameCacheUpdated({
      gameId: game.gameId,
      newTurn: subject === SNS_MESSAGES.TURN_SUBMITTED
    });
  }
}

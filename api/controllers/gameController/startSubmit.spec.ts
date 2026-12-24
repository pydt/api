import 'reflect-metadata';
import { expect } from 'chai';
import { describe, it } from 'mocha';
import { It, Mock } from 'typemoq';
import { IGameRepository } from '../../../lib/dynamoose/gameRepository';
import { Game, GamePlayer } from '../../../lib/models';
import { IS3Provider } from '../../../lib/s3Provider';
import { GAME_OVER_MESSAGE } from '../../../lib/util/gameUtil';
import { HttpRequest } from '../../framework';
import { GameController_StartSubmit } from './startSubmit';

describe('GameController_StartSubmit', () => {
  const start = (p1: Partial<GamePlayer>) => {
    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.getOrThrow404(It.isAny()))
      .returns(gameId =>
        Promise.resolve({
          gameId,
          currentPlayerSteamId: 'p1',
          gameTurnRangeKey: 4,
          players: [{ steamId: 'p1', ...p1 }, { steamId: 'p2', hasSurrendered: true }, {}]
        } as Game)
      );
    const s3Mock = Mock.ofType<IS3Provider>();
    s3Mock
      .setup(x => x.signedPutUrl(It.isAny(), It.isAny(), It.isAny()))
      .returns(() => Promise.resolve('put'));

    return new GameController_StartSubmit(gameRepositoryMock.object, s3Mock.object)
      .startSubmit({ user: 'p1' } as HttpRequest, 'GAME_ID')
      .then(
        x => x.putUrl,
        err => `${err.statusCode} ${err.message}`
      );
  };

  it('refuses a turn for a game everyone has left (#885)', async () => {
    expect(await start({ hasSurrendered: true })).to.eq(`400 ${GAME_OVER_MESSAGE}`);
  });

  it('lets the last player keep playing on their own', async () => {
    expect(await start({})).to.eq('put');
  });
});

import 'reflect-metadata';
import { expect } from 'chai';
import { describe, it } from 'mocha';
import { It, Mock } from 'typemoq';
import { IGameRepository } from '../../../lib/dynamoose/gameRepository';
import { IGameTurnRepository } from '../../../lib/dynamoose/gameTurnRepository';
import { IUserRepository } from '../../../lib/dynamoose/userRepository';
import { CIV6_GAME } from '../../../lib/metadata/civGames/civ6';
import { Game, GamePlayer, GameTurn, User } from '../../../lib/models';
import { Civ6SaveHandler } from '../../../lib/saveHandlers/civ6SaveHandler';
import { ActorType, SaveHandler } from '../../../lib/saveHandlers/saveHandler';
import { IGameTurnService } from '../../../lib/services/gameTurnService';
import { HttpRequest } from '../../framework';
import { GameController_FinishSubmit } from './finishSubmit';
import { IPrivateUserDataRepository } from '../../../lib/dynamoose/privateUserDataRepository';
import { ISnsProvider } from '../../../lib/snsProvider';
import { GAME_OVER_MESSAGE } from '../../../lib/util/gameUtil';

describe('GameController_FinishSubmit', () => {
  it('should be able to handle weird new EarthStandard map name', async () => {
    const GAME_ID = 'GAME_ID';
    const USER_ID = 'USER_ID';

    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.getOrThrow404(GAME_ID))
      .returns(x =>
        Promise.resolve({
          gameId: x,
          currentPlayerSteamId: USER_ID,
          mapFile: 'EarthStandard.Civ6Map',
          slots: 2,
          round: 5,
          gameType: CIV6_GAME.id,
          createdBySteamId: USER_ID,
          players: [{ steamId: USER_ID }, { steamId: 'player2' }]
        } as Game)
      );

    const gameTurnRepositoryMock = Mock.ofType<IGameTurnRepository>();
    gameTurnRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() =>
        Promise.resolve<GameTurn>({
          round: 5
        } as GameTurn)
      );

    const userRepositoryMock = Mock.ofType<IUserRepository>();
    userRepositoryMock
      .setup(x => x.getUsersForGame(It.isAny()))
      .returns(() => Promise.resolve<User[]>([]));

    const gameTurnServiceMock = Mock.ofType<IGameTurnService>();
    gameTurnServiceMock
      .setup(x => x.parseSaveFile(It.isAny(), It.isAny()))
      .returns(
        () =>
          ({
            civData: [{ isCurrentTurn: false }, { isCurrentTurn: true }],
            gameTurn: 5,
            parsedDlcs: [],
            mapFile:
              '{4873eb62-8ccc-4574-b784-dda455e74e68}Maps/EarthMaps/EarthStandard_XP2.Civ6Map'
          }) as SaveHandler
      );

    const pudMock = Mock.ofType<IPrivateUserDataRepository>();
    pudMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() =>
        Promise.resolve({
          steamId: '1'
        })
      );

    const gcfs = new GameController_FinishSubmit(
      gameRepositoryMock.object,
      gameTurnRepositoryMock.object,
      userRepositoryMock.object,
      gameTurnServiceMock.object,
      pudMock.object,
      Mock.ofType<ISnsProvider>().object
    );

    const game = await gcfs.finishSubmit({ user: USER_ID } as HttpRequest, GAME_ID);
    expect(game.currentPlayerSteamId).to.eq('player2');
  });

  it('hands newly defeated players to moveToNextTurn (#883)', async () => {
    const users = ['p1', 'p2', 'p3'].map(steamId => ({ steamId }) as User);
    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.getOrThrow404(It.isAny()))
      .returns(gameId =>
        Promise.resolve({
          gameId,
          currentPlayerSteamId: 'p1',
          slots: 3,
          round: 5,
          gameType: CIV6_GAME.id,
          createdBySteamId: 'p1',
          players: users.map(x => ({ steamId: x.steamId }))
        } as Game)
      );
    const gameTurnRepositoryMock = Mock.ofType<IGameTurnRepository>();
    gameTurnRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() => Promise.resolve({ round: 5 } as GameTurn));
    const userRepositoryMock = Mock.ofType<IUserRepository>();
    userRepositoryMock
      .setup(x => x.getUsersForGame(It.isAny()))
      .returns(() => Promise.resolve(users));
    const gameTurnServiceMock = Mock.ofType<IGameTurnService>();
    gameTurnServiceMock
      .setup(x => x.parseSaveFile(It.isAny(), It.isAny()))
      .returns(
        () =>
          ({
            civData: [
              { type: ActorType.HUMAN },
              { type: ActorType.DEAD },
              { type: ActorType.HUMAN, isCurrentTurn: true }
            ],
            gameTurn: 5,
            parsedDlcs: []
          }) as SaveHandler
      );
    let defeated: User[];
    gameTurnServiceMock
      .setup(x => x.moveToNextTurn(It.isAny(), It.isAny(), It.isAny(), It.isAny()))
      .returns((_game, _turn, _user, defeatedUsers) => {
        defeated = defeatedUsers;
        return Promise.resolve();
      });
    const pudMock = Mock.ofType<IPrivateUserDataRepository>();
    pudMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() => Promise.resolve({ steamId: 'p1' }));

    const game = await new GameController_FinishSubmit(
      gameRepositoryMock.object,
      gameTurnRepositoryMock.object,
      userRepositoryMock.object,
      gameTurnServiceMock.object,
      pudMock.object,
      Mock.ofType<ISnsProvider>().object
    ).finishSubmit({ user: 'p1' } as HttpRequest, 'GAME_ID');

    expect(defeated.map(x => x.steamId)).to.deep.equal(['p2']);
    expect(game.currentPlayerSteamId).to.eq('p3');
  });

  // p2 has already surrendered; p1 is the last player
  const submitLastPlayer = (p1: Partial<GamePlayer>, p1Type: ActorType) => {
    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.getOrThrow404(It.isAny()))
      .returns(gameId =>
        Promise.resolve({
          gameId,
          currentPlayerSteamId: 'p1',
          slots: 2,
          round: 5,
          gameType: CIV6_GAME.id,
          createdBySteamId: 'p1',
          players: [
            { steamId: 'p1', ...p1 },
            { steamId: 'p2', hasSurrendered: true }
          ]
        } as Game)
      );
    const gameTurnRepositoryMock = Mock.ofType<IGameTurnRepository>();
    gameTurnRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() => Promise.resolve({ round: 5 } as GameTurn));
    const userRepositoryMock = Mock.ofType<IUserRepository>();
    userRepositoryMock
      .setup(x => x.getUsersForGame(It.isAny()))
      .returns(() => Promise.resolve([{ steamId: 'p1' } as User]));
    const gameTurnServiceMock = Mock.ofType<IGameTurnService>();
    gameTurnServiceMock
      .setup(x => x.parseSaveFile(It.isAny(), It.isAny()))
      .returns(
        () =>
          ({
            civData: [{ type: p1Type, isCurrentTurn: true }, { type: ActorType.AI }],
            gameTurn: 6,
            parsedDlcs: []
          }) as SaveHandler
      );
    const pudMock = Mock.ofType<IPrivateUserDataRepository>();
    pudMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() => Promise.resolve({ steamId: 'p1' }));

    return new GameController_FinishSubmit(
      gameRepositoryMock.object,
      gameTurnRepositoryMock.object,
      userRepositoryMock.object,
      gameTurnServiceMock.object,
      pudMock.object,
      Mock.ofType<ISnsProvider>().object
    )
      .finishSubmit({ user: 'p1' } as HttpRequest, 'GAME_ID')
      .then(
        () => 'ok',
        err => `${err.statusCode} ${err.message}`
      );
  };

  it('says the game is over when nobody is left to play (#885)', async () => {
    expect(await submitLastPlayer({ hasSurrendered: true }, ActorType.HUMAN)).to.eq(
      `400 ${GAME_OVER_MESSAGE}`
    );
    // The save itself defeats the last player
    expect(await submitLastPlayer({}, ActorType.DEAD)).to.eq(`400 ${GAME_OVER_MESSAGE}`);
  });

  it('still lets the last player keep playing on their own', async () => {
    expect(await submitLastPlayer({}, ActorType.HUMAN)).to.eq('ok');
  });

  it('should return bad dlc info', async () => {
    const GAME_ID = 'GAME_ID';
    const USER_ID = 'USER_ID';

    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.getOrThrow404(GAME_ID))
      .returns(x =>
        Promise.resolve({
          gameId: x,
          currentPlayerSteamId: USER_ID,
          mapFile: 'EarthStandard.Civ6Map',
          slots: 2,
          round: 5,
          dlc: ['3809975F-263F-40A2-A747-8BFB171D821A', '2F6E858A-28EF-46B3-BEAC-B985E52E9BC1'],
          gameType: CIV6_GAME.id,
          createdBySteamId: USER_ID,
          players: [{ steamId: USER_ID }, { steamId: 'player2' }]
        } as Game)
      );

    const gameTurnRepositoryMock = Mock.ofType<IGameTurnRepository>();
    gameTurnRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() =>
        Promise.resolve<GameTurn>({
          round: 5
        } as GameTurn)
      );

    const userRepositoryMock = Mock.ofType<IUserRepository>();
    userRepositoryMock
      .setup(x => x.getUsersForGame(It.isAny()))
      .returns(() => Promise.resolve<User[]>([]));

    const gameTurnServiceMock = Mock.ofType<IGameTurnService>();
    gameTurnServiceMock
      .setup(x => x.parseSaveFile(It.isAny(), It.isAny()))
      .returns(
        () =>
          ({
            civData: [{ isCurrentTurn: false }, { isCurrentTurn: true }],
            gameTurn: 5,
            parsedDlcs: [
              '02A8BDDE-67EA-4D38-9540-26E685E3156E',
              '2F6E858A-28EF-46B3-BEAC-B985E52E9BC1'
            ],
            mapFile:
              '{4873eb62-8ccc-4574-b784-dda455e74e68}Maps/EarthMaps/EarthStandard_XP2.Civ6Map'
          }) as SaveHandler
      );

    const gcfs = new GameController_FinishSubmit(
      gameRepositoryMock.object,
      gameTurnRepositoryMock.object,
      userRepositoryMock.object,
      gameTurnServiceMock.object,
      Mock.ofType<IPrivateUserDataRepository>().object,
      Mock.ofType<ISnsProvider>().object
    );

    try {
      await gcfs.finishSubmit({ user: USER_ID } as HttpRequest, GAME_ID);
      expect(false).to.be.true;
    } catch (e) {
      expect(e.message).to
        .eq(`DLC mismatch!  Please ensure that you have the correct DLC enabled (or disabled)!
Enabled but not in save: Poland Civilization & Scenario Pack
In save but not enabled: Aztec Civilization Pack`);
    }
  });

  it('lets the Civ 6 handler accept a congress save after a skip wrapped the round', async () => {
    const GAME_ID = 'GAME_ID';
    const USER_ID = 'USER_ID';

    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.getOrThrow404(GAME_ID))
      .returns(x =>
        Promise.resolve({
          gameId: x,
          currentPlayerSteamId: USER_ID,
          slots: 3,
          round: 102,
          gameType: CIV6_GAME.id,
          createdBySteamId: USER_ID,
          roundAdvancedWithoutSave: true,
          players: [{ steamId: USER_ID }, { steamId: 'player2' }, { steamId: 'player3' }]
        } as Game)
      );

    const gameTurnRepositoryMock = Mock.ofType<IGameTurnRepository>();
    gameTurnRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() => Promise.resolve<GameTurn>({ turn: 300, round: 102 } as GameTurn));

    const userRepositoryMock = Mock.ofType<IUserRepository>();
    userRepositoryMock
      .setup(x => x.getUsersForGame(It.isAny()))
      .returns(() => Promise.resolve<User[]>([]));

    // The real Civ 6 resolveNextTurn, on a stand-in save
    const save = {
      civData: [{ isCurrentTurn: false }, { isCurrentTurn: false }, { isCurrentTurn: true }],
      gameTurn: 101,
      parsedDlcs: []
    } as SaveHandler;
    save.resolveNextTurn = Civ6SaveHandler.prototype.resolveNextTurn.bind(save);

    const gameTurnServiceMock = Mock.ofType<IGameTurnService>();
    gameTurnServiceMock.setup(x => x.parseSaveFile(It.isAny(), It.isAny())).returns(() => save);

    const pudMock = Mock.ofType<IPrivateUserDataRepository>();
    pudMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() => Promise.resolve({ steamId: '1' }));

    const gcfs = new GameController_FinishSubmit(
      gameRepositoryMock.object,
      gameTurnRepositoryMock.object,
      userRepositoryMock.object,
      gameTurnServiceMock.object,
      pudMock.object,
      Mock.ofType<ISnsProvider>().object
    );

    const game = await gcfs.finishSubmit({ user: USER_ID } as HttpRequest, GAME_ID);
    expect(game.currentPlayerSteamId).to.eq('player3');
    expect(game.round).to.eq(101);
    expect(game.flags).to.deep.eq(['CIV6_CONGRESS_TURN']);
    expect(game.roundAdvancedWithoutSave).to.eq(undefined);
  });
});

import 'reflect-metadata';
import { expect } from 'chai';
import { describe, it } from 'mocha';
import { It, Mock, Times } from 'typemoq';
import { IGameRepository } from '../../../lib/dynamoose/gameRepository';
import { IGameTurnRepository } from '../../../lib/dynamoose/gameTurnRepository';
import { IPrivateUserDataRepository } from '../../../lib/dynamoose/privateUserDataRepository';
import { IUserRepository } from '../../../lib/dynamoose/userRepository';
import { ISesProvider } from '../../../lib/email/sesProvider';
import { Game, GameTurn, User } from '../../../lib/models';
import { IGameTurnService } from '../../../lib/services/gameTurnService';
import { ISnsProvider } from '../../../lib/snsProvider';
import { HttpRequest } from '../../framework';
import { GameController_Surrender } from './surrender';

const ADMIN = 'admin';
const OLD = new Date('2026-01-01T00:00:00Z');

// The admin kicks `kicked` (more than 24 hours after the last turn) and we return what got saved
const runKick = async (kicked: string, current = 'p2') => {
  const game = {
    gameId: 'g1',
    gameType: 'CIV6',
    createdBySteamId: ADMIN,
    inProgress: true,
    gameTurnRangeKey: 50,
    round: 10,
    currentPlayerSteamId: current,
    lastTurnEndDate: OLD,
    turnTimerMinutes: 2880,
    players: [{ steamId: ADMIN }, { steamId: 'p2' }, { steamId: 'p3' }]
  } as Game;

  const turn = {
    gameId: 'g1',
    turn: 50,
    round: 10,
    playerSteamId: current,
    startDate: OLD
  } as GameTurn;

  const users = Mock.ofType<IUserRepository>();
  users
    .setup(x => x.get(It.isAnyString()))
    .returns(id => Promise.resolve({ steamId: id, activeGameIds: ['g1'] } as User));
  users.setup(x => x.saveVersioned(It.isAny())).returns(u => Promise.resolve(u));

  const games = Mock.ofType<IGameRepository>();
  games.setup(x => x.getOrThrow404('g1')).returns(() => Promise.resolve(game));
  // Like dynamoose: players is a JSON string until the save finishes. typemoq hands callbacks copies
  // of the arguments, so change the controller's game object directly.
  games
    .setup(x => x.saveVersioned(It.isAny()))
    .returns(async () => {
      const players = game.players;
      game.players = JSON.stringify(players) as unknown as Game['players'];
      await new Promise(resolve => setTimeout(resolve, 5));
      game.players = players;
      return game;
    });

  const turns = Mock.ofType<IGameTurnRepository>();
  turns.setup(x => x.get(It.isAny())).returns(() => Promise.resolve(turn));
  turns.setup(x => x.saveVersioned(It.isAny())).returns(t => Promise.resolve(t));

  const puds = Mock.ofType<IPrivateUserDataRepository>();
  puds.setup(x => x.getUserDataForGame(It.isAny())).returns(() => Promise.resolve([]));

  const gameTurnService = Mock.ofType<IGameTurnService>();
  gameTurnService
    .setup(x => x.getAndUpdateSaveFileForGameState(It.isAny()))
    .returns(async () => {
      // The real one reads the save from S3 first, then cleanupSave looks up players like this
      await new Promise(resolve => setTimeout(resolve, 1));
      game.players.find(p => p.steamId === game.currentPlayerSteamId);
    });

  const sns = Mock.ofType<ISnsProvider>();

  const controller = new GameController_Surrender(
    users.object,
    puds.object,
    games.object,
    turns.object,
    gameTurnService.object,
    Mock.ofType<ISesProvider>().object,
    sns.object
  );

  await controller.surrender({ user: ADMIN } as HttpRequest, 'g1', { kickUserId: kicked });

  return { game, turn, sns };
};

describe('GameController_Surrender', () => {
  it('restarts the timer the website shows when the current player is kicked (#10612)', async () => {
    const before = Date.now();
    const { game, turn } = await runKick('p2');

    expect(game.currentPlayerSteamId).to.eq('p3');
    expect(turn.playerSteamId).to.eq('p3');
    expect(turn.startDate.getTime()).to.be.at.least(before);
    expect(game.lastTurnEndDate).to.deep.eq(turn.startDate);
  });

  it("leaves the timer alone when the kicked player wasn't up", async () => {
    const { game, turn } = await runKick('p3');

    expect(game.currentPlayerSteamId).to.eq('p2');
    expect(turn.startDate).to.deep.eq(OLD);
    expect(game.lastTurnEndDate).to.deep.eq(OLD);
  });

  it('moves to the next round when the last player is kicked, and marks that no save did it', async () => {
    const { game, turn } = await runKick('p3', 'p3');

    expect(game.currentPlayerSteamId).to.eq(ADMIN);
    expect(game.round).to.eq(11);
    expect(turn.round).to.eq(11);
    expect(game.roundAdvancedWithoutSave).to.eq(true);
  });

  it("updates the save file after the game is saved, so it doesn't see players mid-save (#882)", async () => {
    const { game, sns } = await runKick('p3');

    sns.verify(x => x.turnSubmitted(game), Times.once());
  });
});

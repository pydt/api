import { difference } from 'lodash';
import { Post, Request, Response, Route, Security, Tags } from 'tsoa';
import { GAME_REPOSITORY_SYMBOL, IGameRepository } from '../../../lib/dynamoose/gameRepository';
import {
  GAME_TURN_REPOSITORY_SYMBOL,
  IGameTurnRepository
} from '../../../lib/dynamoose/gameTurnRepository';
import {
  IPrivateUserDataRepository,
  PRIVATE_USER_DATA_REPOSITORY_SYMBOL
} from '../../../lib/dynamoose/privateUserDataRepository';
import { IUserRepository, USER_REPOSITORY_SYMBOL } from '../../../lib/dynamoose/userRepository';
import { inject, provideSingleton } from '../../../lib/ioc';
import { RANDOM_CIV } from '../../../lib/metadata/civGame';
import { PYDT_METADATA } from '../../../lib/metadata/metadata';
import { Game, GamePlayer } from '../../../lib/models';
import { ActorType } from '../../../lib/saveHandlers/saveHandler';
import { GAME_TURN_SERVICE_SYMBOL, IGameTurnService } from '../../../lib/services/gameTurnService';
import { GAME_OVER_MESSAGE, GameUtil } from '../../../lib/util/gameUtil';
import { ErrorResponse, HttpRequest, HttpResponseError } from '../../framework';
import { ISnsProvider, SNS_PROVIDER_SYMBOL } from '../../../lib/snsProvider';

@Route('game')
@Tags('game')
@provideSingleton(GameController_FinishSubmit)
export class GameController_FinishSubmit {
  constructor(
    @inject(GAME_REPOSITORY_SYMBOL) private gameRepository: IGameRepository,
    @inject(GAME_TURN_REPOSITORY_SYMBOL) private gameTurnRepository: IGameTurnRepository,
    @inject(USER_REPOSITORY_SYMBOL) private userRepository: IUserRepository,
    @inject(GAME_TURN_SERVICE_SYMBOL) private gameTurnService: IGameTurnService,
    @inject(PRIVATE_USER_DATA_REPOSITORY_SYMBOL) private pudRepository: IPrivateUserDataRepository,
    @inject(SNS_PROVIDER_SYMBOL) private sns: ISnsProvider
  ) {}

  @Security('api_key')
  @Response<ErrorResponse>(401, 'Unauthorized')
  @Post('{gameId}/turn/finishSubmit')
  public async finishSubmit(@Request() request: HttpRequest, gameId: string): Promise<Game> {
    const game = await this.gameRepository.getOrThrow404(gameId);

    if (game.currentPlayerSteamId !== request.user) {
      throw new HttpResponseError(400, `It's not your turn!`);
    }

    const gameTurn = await this.gameTurnRepository.get({
      gameId: game.gameId,
      turn: game.gameTurnRangeKey
    });
    game.gameTurnRangeKey++;

    const users = await this.userRepository.getUsersForGame(game);
    const user = users.find(u => {
      return u.steamId === request.user;
    });

    const buffer = await this.gameTurnService.loadSaveFile(game);
    const saveHandler = this.gameTurnService.parseSaveFile(buffer, game);
    const civGame = PYDT_METADATA.civGames.find(x => x.id === game.gameType);

    const numCivs = saveHandler.civData.length;
    const parsedRound = saveHandler.gameTurn;
    const gameDlc = game.dlc || [];

    const notInSave = difference(gameDlc, saveHandler.parsedDlcs).filter(x => {
      const dlc = civGame.dlcs.find(d => d.id === x);

      // Don't fail community DLC for now
      return !dlc?.community;
    });

    const notInGame = difference(saveHandler.parsedDlcs, gameDlc).filter(x => {
      const dlc = civGame.dlcs.find(d => d.id === x);

      // Don't fail community DLC for now
      return !dlc?.community;
    });

    if (notInSave.length || notInGame.length) {
      throw new HttpResponseError(
        400,
        `DLC mismatch!  Please ensure that you have the correct DLC enabled (or disabled)!${
          notInSave.length
            ? `
Enabled but not in save: ${notInSave
                .map(x => civGame.dlcs.find(y => y.id === x)?.displayName)
                .join(', ')}`
            : ''
        }${
          notInGame.length
            ? `
In save but not enabled: ${notInGame
                .map(x => civGame.dlcs.find(y => y.id === x)?.displayName)
                .join(', ')}`
            : ''
        }`
      );
    }

    if (numCivs !== game.slots) {
      throw new HttpResponseError(
        400,
        `Invalid number of civs in save file! (actual: ${numCivs}, expected: ${game.slots})`
      );
    }

    if (game.gameSpeed && game.gameSpeed !== saveHandler.gameSpeed) {
      throw new HttpResponseError(
        400,
        `Invalid game speed in save file!  (actual: ${saveHandler.gameSpeed}, expected: ${game.gameSpeed})`
      );
    }

    if (game.mapFile) {
      const map = civGame.maps.find(x => x.file === game.mapFile);
      const saveMap = saveHandler.mapFile || '';

      if (map && map.regex) {
        if (!new RegExp(map.regex).test(saveMap)) {
          throw new HttpResponseError(
            400,
            `Invalid map file in save file! (actual: ${saveMap}, expected regex: ${map.regex})`
          );
        }
      } else if (saveMap.toLowerCase().indexOf(game.mapFile.toLowerCase()) < 0) {
        throw new HttpResponseError(
          400,
          `Invalid map file in save file! (actual: ${saveMap}, expected: ${game.mapFile})`
        );
      }
    }

    if (game.mapSize && game.mapSize !== saveHandler.mapSize) {
      throw new HttpResponseError(
        400,
        `Invalid map size in save file! (actual: ${saveHandler.mapSize}, expected: ${game.mapSize})`
      );
    }

    const newDefeatedPlayers = [];

    for (let i = 0; i < saveHandler.civData.length; i++) {
      const civ = saveHandler.civData[i];

      if (game.players[i]) {
        const actualCiv = civ.leaderName;
        const expectedCiv = game.players[i].civType;

        if (!expectedCiv || expectedCiv === RANDOM_CIV.leaderKey) {
          game.players[i].civType = actualCiv;
        } else if (actualCiv !== expectedCiv) {
          throw new HttpResponseError(
            400,
            `Incorrect civ type in save file! (actual: ${actualCiv}, expected: ${expectedCiv})`
          );
        }

        // For Civ 7: validate the civilization on turn 1, then always update it so
        // the UI reflects the current era's civ (Civ 7 civs change at era boundaries).
        if (civGame?.separateLeaderCiv) {
          const actualCiv = civ.civName;

          if (gameTurn.turn === 1) {
            const expectedCiv = game.players[i].civilization;

            if (expectedCiv && expectedCiv !== RANDOM_CIV.civKey && actualCiv !== expectedCiv) {
              throw new HttpResponseError(
                400,
                `Incorrect civilization in save file! (actual: ${actualCiv}, expected: ${expectedCiv})`
              );
            }
          }

          game.players[i].civilization = actualCiv;
        }

        // Keep track of dead civs so we don't have people join a dead civ
        game.players[i].isDead = civ.type === ActorType.DEAD;

        if (GameUtil.playerIsHuman(game.players[i])) {
          if (civ.type === ActorType.DEAD) {
            // Player has been defeated!
            GameUtil.markPlayerSurrendered(game.players[i]);
            newDefeatedPlayers.push(game.players[i]);
          } else if (civ.type === ActorType.AI) {
            // This is OK, type will be reset in updateSaveFileForGameState, and may be wrong
            // because of skipped turns!
            // throw new HttpResponseError(400, `Expected civ ${i + 1} to be human!`);
          }
        } else {
          if (civ.type === ActorType.HUMAN) {
            // I'm not sure that we care about this, either, should be set properly in updateSaveFileForGameState
            // throw new HttpResponseError(400, `Expected civ ${i + 1} to be AI/Dead!`);
          }
        }
      } else {
        if (civ.type === ActorType.HUMAN) {
          throw new HttpResponseError(400, `Expected civ ${i + 1} to be AI/Dead!`);
        }

        game.players[i] = {
          civType: civ.leaderName
        } as GamePlayer;
      }
    }

    // Nobody left to play: everyone has surrendered, or this save defeats the last player (#885)
    if (!GameUtil.getHumans(game).length) {
      throw new HttpResponseError(400, GAME_OVER_MESSAGE);
    }

    let expectedRound = gameTurn.round;
    let nextPlayerIndex = GameUtil.getNextPlayerIndex(game);

    if (gameTurn.turn === 1 || game.resetGameStateOnNextUpload) {
      // When starting a game, take whatever round is in the file.  This allows starting in different eras.
      expectedRound = parsedRound;

      // Also take whatever player is active in the file.  This helps with migrating games from PBC/online.
      nextPlayerIndex = saveHandler.civData.findIndex(x => x.isCurrentTurn);

      game.resetGameStateOnNextUpload = false;

      if (nextPlayerIndex === -1) {
        throw new HttpResponseError(
          400,
          `Couldn't detect the current player in the save file.  If you're converting this game from PBC or Online multiplayer, you may need to play a turn in Hotseat mode to get the file converted properly.`
        );
      }
    } else {
      // Civ 6 World Congress sessions can keep the round the same or skip players
      const nextTurn = saveHandler.resolveNextTurn?.(game, gameTurn.round);

      if (nextTurn) {
        nextPlayerIndex = nextTurn.nextPlayerIndex;
        expectedRound = nextTurn.round;

        // After a skip wrapped the round, this turn was really played in the old round
        if (expectedRound < gameTurn.round) {
          gameTurn.round = expectedRound;
        }
      } else if (nextPlayerIndex <= GameUtil.getCurrentPlayerIndex(game)) {
        expectedRound++;
      }
    }

    if (!saveHandler.civData[nextPlayerIndex].isCurrentTurn) {
      throw new HttpResponseError(
        400,
        `Incorrect player turn in save file!  This probably means it is still your turn and you have some more moves to make!`
      );
    }

    if (expectedRound !== parsedRound) {
      throw new HttpResponseError(
        400,
        `Incorrect game turn in save file! (actual: ${parsedRound}, expected: ${expectedRound})`
      );
    }

    game.currentPlayerSteamId = game.players[nextPlayerIndex].steamId;
    game.round = expectedRound;
    delete game.roundAdvancedWithoutSave;
    game.completed = GameUtil.calculateIsCompleted(game);
    const sendFinalizedMessage = game.completed && !game.finalized;
    game.finalized = game.completed;

    GameUtil.possiblyUpdateAdmin(game);

    await this.gameTurnService.updateSaveFileForGameState(game, users, saveHandler);
    await this.gameTurnService.moveToNextTurn(
      game,
      gameTurn,
      user,
      users.filter(u => newDefeatedPlayers.some(p => p.steamId === u?.steamId))
    );

    if (newDefeatedPlayers.length) {
      await this.gameTurnService.announceDefeatedPlayers(game, users, newDefeatedPlayers);
    }

    if (sendFinalizedMessage) {
      await this.sns.gameFinalized(game);
    }

    const pud = await this.pudRepository.get(request.user);
    pud.lastTurnIpAddress = request.sourceIp;
    await this.pudRepository.saveVersioned(pud);

    return game;
  }
}

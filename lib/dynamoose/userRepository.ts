import { Config } from '../config';
import { provideSingleton } from '../ioc';
import { User, DeprecatedUser } from '../models/user';
import { BaseDynamooseRepository, IRepository } from './common';
import { Game, GameTypeTurnData } from '../models';
import { legacyBoolean, legacyStringSet } from '../util/dynamooseLegacy';
import { StatsUtil } from '../util/statsUtil';

export const USER_REPOSITORY_SYMBOL = Symbol('IUserRepository');

export interface IUserRepository extends IRepository<string, User> {
  allUsers(): Promise<User[]>;
  usersWithTurnsPlayed(): Promise<User[]>;
  substituteUsers(): Promise<User[]>;
  getUsersForGame(game: Game, consistent?: boolean): Promise<User[]>;
}

@provideSingleton(USER_REPOSITORY_SYMBOL)
export class UserRepository
  extends BaseDynamooseRepository<string, User>
  implements IUserRepository
{
  constructor() {
    super(Config.resourcePrefix + 'user', {
      steamId: {
        type: String,
        hashKey: true
      },
      displayName: {
        type: String,
        required: true
      },
      avatarSmall: String,
      avatarMedium: String,
      avatarFull: String,
      steamProfileUrl: String,
      emailAddress: String, // Obsolete
      activeGameIds: legacyStringSet(),
      inactiveGameIds: legacyStringSet(),
      vacationMode: legacyBoolean(),
      timezone: String,
      comments: String,
      webhookUrl: String, // Obsolete
      forumUsername: String,
      firstTurnEndDate: Date,
      lastTurnEndDate: Date,
      turnsPlayed: {
        type: Number,
        default: 0
      },
      turnsSkipped: {
        type: Number,
        default: 0
      },
      timeTaken: {
        type: Number,
        default: 0
      },
      fastTurns: {
        type: Number,
        default: 0
      },
      slowTurns: {
        type: Number,
        default: 0
      },
      hourOfDayQueue: {
        type: String
      },
      dayOfWeekQueue: {
        type: String
      },
      turnLengthBuckets: {
        type: String,
        get: (value: string) => (value ? JSON.parse(value) : {}),
        pydtSet: (value: Record<number, number>) => JSON.stringify(value)
      },
      yearBuckets: {
        type: String,
        get: (value: string) => (value ? JSON.parse(value) : {}),
        pydtSet: (value: Record<number, number>) => JSON.stringify(value)
      },
      /*statsByGameType: [
        {
          gameType: String,
          lastTurnEndDate: Date,
          activeGames: {
            type: Number,
            default: 0
          },
          totalGames: {
            type: Number,
            default: 0
          },
          turnsPlayed: {
            type: Number,
            default: 0
          },
          turnsSkipped: {
            type: Number,
            default: 0
          },
          timeTaken: {
            type: Number,
            default: 0
          },
          fastTurns: {
            type: Number,
            default: 0
          },
          slowTurns: {
            type: Number,
            default: 0
          }
        }
      ],*/
      statsByGameType: {
        // Legacy complex array, see above
        type: String,
        get: (value: string) =>
          (value ? JSON.parse(value) : []).map(x => StatsUtil.fixTurnDataDates(x)),
        pydtSet: (value: GameTypeTurnData[]) => {
          return JSON.stringify(
            (value || []).map(x => ({
              ...x,
              activeGames: x.activeGames || 0,
              totalGames: x.totalGames || 0,
              turnsPlayed: x.turnsPlayed || 0,
              turnsSkipped: x.turnsSkipped || 0,
              timeTaken: x.timeTaken || 0,
              fastTurns: x.fastTurns || 0,
              slowTurns: x.slowTurns || 0
            }))
          );
        }
      },
      willSubstituteForGameTypes: legacyStringSet(),
      dataVersion: Number,
      recentTurnAverage: Number,
      recentTurnCount: Number,
      banned: legacyBoolean(),
      canCreateMultipleGames: legacyBoolean()
    });
  }

  allUsers() {
    return this.scanAllUsers(false, () => {
      return this.scan();
    });
  }

  // Read-only, and only the fields the stats pages use: this is every player, so it adds up
  usersWithTurnsPlayed() {
    return this.scanReadOnly(
      [
        'steamId',
        'displayName',
        'avatarSmall',
        'activeGameIds',
        'inactiveGameIds',
        'statsByGameType',
        'recentTurnAverage',
        'recentTurnCount',
        'dayOfWeekQueue',
        'fastTurns',
        'firstTurnEndDate',
        'hourOfDayQueue',
        'lastTurnEndDate',
        'slowTurns',
        'timeTaken',
        'turnLengthBuckets',
        'turnsPlayed',
        'turnsSkipped',
        'yearBuckets'
      ],
      {
        FilterExpression: '#turnsPlayed > :zero',
        ExpressionAttributeValues: { ':zero': { N: '0' } }
      }
    );
  }

  substituteUsers() {
    return this.scanAllUsers(true, () => {
      return this.scan().where('willSubstituteForGameTypes').exists();
    });
  }

  public getUsersForGame(game: Game, consistent?: boolean): Promise<User[]> {
    const steamIds = game.players.map(x => x.steamId).filter(Boolean);
    return this.batchGet(steamIds, consistent).then(users => {
      // make sure they're sorted correctly...
      const playersWithSteamIds = game.players.filter(player => {
        return !!player.steamId;
      });

      return playersWithSteamIds.map(player => {
        return users.find(user => {
          return user.steamId === player.steamId;
        });
      });
    });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async scanAllUsers(removeEmail: boolean, createScanQuery: () => any) {
    const result: User[] = [];
    let lastKey;

    do {
      let scan = createScanQuery();

      if (lastKey) {
        scan = scan.startAt(lastKey);
      }

      const users: User[] = await scan.exec();

      for (const user of users) {
        if (removeEmail) {
          delete (user as DeprecatedUser).emailAddress; // make sure email address isn't returned!
        }

        result.push(user);
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      lastKey = (users as any).lastKey;
    } while (lastKey);

    return result;
  }
}

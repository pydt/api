import 'reflect-metadata';
import { describe, it } from 'mocha';
import { It, Mock, Times } from 'typemoq';
import { IGameRepository } from '../../lib/dynamoose/gameRepository';
import { IGameTurnRepository } from '../../lib/dynamoose/gameTurnRepository';
import { IScheduledJobRepository } from '../../lib/dynamoose/scheduledJobRepository';
import { IUserRepository } from '../../lib/dynamoose/userRepository';
import { Game, GameTurn, ScheduledJob, User } from '../../lib/models';
import { IGameTurnService } from '../../lib/services/gameTurnService';
import { CheckTurnTimerJobs } from './checkTurnTimerJobs';

// Runs the cron for one game whose current player (p2) is past a 1 hour turn timer, and returns the
// turn service mock so the test can check whether the turn was skipped
const runTimer = async (
  gameProps: Partial<Game>,
  substitutionRequested: boolean,
  user?: Partial<User>
) => {
  const game = {
    gameId: 'g1',
    gameTurnRangeKey: 50,
    currentPlayerSteamId: 'p2',
    turnTimerMinutes: 60,
    turnTimerVacationHandling: 'SKIP_AFTER_TIMER',
    players: [{ steamId: 'p1' }, { steamId: 'p2', substitutionRequested }],
    ...gameProps
  } as Game;

  const turn = {
    gameId: 'g1',
    turn: 50,
    playerSteamId: 'p2',
    startDate: new Date(Date.now() - 2 * 60 * 60000)
  } as GameTurn;

  const jobs = Mock.ofType<IScheduledJobRepository>();
  jobs
    .setup(x => x.getWaitingJobs(It.isAny()))
    .returns(() => Promise.resolve([{ gameIds: ['g1'] } as ScheduledJob]));
  jobs.setup(x => x.batchDelete(It.isAny())).returns(() => Promise.resolve());

  const games = Mock.ofType<IGameRepository>();
  games.setup(x => x.batchGet(It.isAny())).returns(() => Promise.resolve([game]));

  const turns = Mock.ofType<IGameTurnRepository>();
  turns.setup(x => x.get(It.isAny())).returns(() => Promise.resolve(turn));

  const users = Mock.ofType<IUserRepository>();
  users.setup(x => x.get('p2')).returns(() => Promise.resolve({ steamId: 'p2', ...user } as User));

  const turnService = Mock.ofType<IGameTurnService>();
  turnService.setup(x => x.skipTurn(It.isAny(), It.isAny())).returns(() => Promise.resolve());

  await new CheckTurnTimerJobs(
    games.object,
    turns.object,
    jobs.object,
    turnService.object,
    users.object
  ).execute();

  return turnService;
};

describe('CheckTurnTimerJobs', () => {
  it('skips an expired turn', async () => {
    const turnService = await runTimer({}, false);
    turnService.verify(x => x.skipTurn(It.isAny(), It.isAny()), Times.once());
  });

  it("doesn't skip turn 1, which has no save yet", async () => {
    const turnService = await runTimer({ gameTurnRangeKey: 1 }, false);
    turnService.verify(x => x.skipTurn(It.isAny(), It.isAny()), Times.never());
  });

  it("doesn't skip a player waiting on a substitute by default (#14493)", async () => {
    const turnService = await runTimer({}, true);
    turnService.verify(x => x.skipTurn(It.isAny(), It.isAny()), Times.never());
  });

  it("doesn't skip a player waiting on a substitute even if they're on vacation (#14493)", async () => {
    const turnService = await runTimer({ turnTimerVacationHandling: 'SKIP_IMMEDIATELY' }, true, {
      vacationMode: true
    });
    turnService.verify(x => x.skipTurn(It.isAny(), It.isAny()), Times.never());
  });

  it('skips a player waiting on a substitute when the game is set to (#14493)', async () => {
    const turnService = await runTimer({ turnTimerSkipSubstitutionRequested: true }, true);
    turnService.verify(x => x.skipTurn(It.isAny(), It.isAny()), Times.once());
  });
});

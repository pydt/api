import 'reflect-metadata';
import { aws as dynamooseAws, Table } from 'dynamoose';
import { expect } from 'chai';
import { describe, it } from 'mocha';
import { v4 as uuid } from 'uuid';
import { Config } from '../config';
import { Game, User } from '../models';
import { GameRepository } from './gameRepository';
import { UserRepository } from './userRepository';

dynamooseAws.ddb.set(
  new dynamooseAws.ddb.DynamoDB({
    endpoint: 'http://localhost:8000',
    region: Config.region
  })
);

Table.defaults.set({
  create: true
});

const json = (x: unknown) => JSON.parse(JSON.stringify(x));

// The read-only paths skip dynamoose, so check they return what dynamoose would
describe('read-only repository reads', () => {
  it('incompleteGamesReadOnly matches incompleteGames, across several batches', async () => {
    const repo = new GameRepository();
    const prefix = uuid();
    const game = (i: number, extra: Partial<Game> = {}) =>
      ({
        gameId: `${prefix}-${i}`,
        createdBySteamId: '1',
        currentPlayerSteamId: '1',
        displayName: `Game ${i}`,
        inProgress: true,
        completed: false,
        players: [{ steamId: '1', lastTurnEndDate: new Date() }, {}],
        ...extra
      }) as Game;

    const full = game(0, {
      dlc: ['a', 'b'],
      flags: ['CIV6_CONGRESS_TURN'],
      gameType: 'CIV7',
      allowJoinAfterStart: true,
      lastTurnEndDate: new Date(),
      turnLengthBuckets: { 3600000: 2 },
      saveHandlerData: { x: 1 }
    } as Partial<Game>);
    const games = [full, ...Array.from({ length: 104 }, (_, i) => game(i + 1))];
    const completed = game(999, { completed: true });

    await Promise.all([...games, completed].map(x => repo.saveVersioned(x)));

    const mine = (list: Game[]) =>
      json(list.filter(x => x.gameId.startsWith(prefix))).sort((a: Game, b: Game) =>
        a.gameId.localeCompare(b.gameId)
      );
    const readOnly = await repo.incompleteGamesReadOnly();

    expect(mine(readOnly)).to.have.length(105);
    expect(mine(readOnly)).to.deep.equal(mine(await repo.incompleteGames()));
    expect(readOnly[0].createdAt).to.be.instanceOf(Date);
  });

  it('usersWithTurnsPlayed returns the stats fields the way get does', async () => {
    const repo = new UserRepository();
    const played = {
      steamId: uuid(),
      displayName: 'played',
      emailAddress: 'secret@example.com',
      turnsPlayed: 3,
      lastTurnEndDate: new Date(),
      activeGameIds: ['g1', 'g2'],
      yearBuckets: { 2026: 3 },
      statsByGameType: [{ gameType: 'CIV6', turnsPlayed: 3, lastTurnEndDate: new Date() }]
    } as unknown as User;
    const idle = { steamId: uuid(), displayName: 'idle' } as User;

    await Promise.all([played, idle].map(x => repo.saveVersioned(x)));

    const users = await repo.usersWithTurnsPlayed();
    const found = users.find(x => x.steamId === played.steamId);
    const expected = await repo.get(played.steamId);

    expect(users.some(x => x.steamId === idle.steamId)).to.equal(false);
    expect(found).to.not.have.property('emailAddress');

    for (const key of Object.keys(found)) {
      expect(json({ v: found[key] }), key).to.deep.equal(json({ v: expected[key] }));
    }

    expect(found.activeGameIds).to.have.members(['g1', 'g2']);
    expect(found.lastTurnEndDate).to.be.instanceOf(Date);
    expect(found.statsByGameType[0].lastTurnEndDate).to.be.instanceOf(Date);
  });
});

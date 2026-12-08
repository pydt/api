import 'reflect-metadata';
import { expect } from 'chai';
import * as civ6 from 'civ6-save-parser';
import { readFileSync } from 'fs';
import { describe, it } from 'mocha';
import { join } from 'path';
import { It, Mock } from 'typemoq';
import { IDiscourseProvider } from '../../../lib/discourseProvider';
import { IGameRepository } from '../../../lib/dynamoose/gameRepository';
import { Game } from '../../../lib/models';
import { IGameTurnService } from '../../../lib/services/gameTurnService';
import { HttpRequest, HttpResponseError } from '../../framework';
import { GameController_Civ6Mods } from './civ6Mods';

const ADMIN = 'admin';
const SAVE = join(__dirname, '../../../testdata/saves/civ6/CATHERINE DE MEDICI 1 4000 BC.Civ6Save');

// The admin deletes `modId` from a save that also has a test mod added. Returns the smack talk posts,
// how many saves were stored, and the result or the error.
const runDelete = async (modId: string) => {
  const game = {
    gameId: 'g1',
    gameType: 'CIV6',
    createdBySteamId: ADMIN,
    inProgress: true,
    discourseTopicId: 123
  } as Game;

  const save = Buffer.concat(
    civ6.addMod(readFileSync(SAVE), 'test-mod-id', 'Test Mod Title').chunks
  );

  const games = Mock.ofType<IGameRepository>();
  games.setup(x => x.getOrThrow404('g1')).returns(() => Promise.resolve(game));

  const turnService = Mock.ofType<IGameTurnService>();
  turnService.setup(x => x.loadSaveFile(It.isAny())).returns(() => Promise.resolve(save));
  let stored = 0;
  turnService
    .setup(x => x.storeSave(It.isAny(), It.isAny()))
    .callback(() => stored++)
    .returns(() => Promise.resolve());

  const posts: string[] = [];
  const discourse = Mock.ofType<IDiscourseProvider>();
  discourse
    .setup(x => x.postToSmack(It.isAny(), It.isAnyString()))
    .callback((_, message: string) => posts.push(message))
    .returns(() => Promise.resolve(undefined));

  const controller = new GameController_Civ6Mods(
    games.object,
    turnService.object,
    discourse.object
  );

  try {
    const mods = await controller.deleteCiv6Mod({ user: ADMIN } as HttpRequest, 'g1', modId);
    return { posts, stored, mods };
  } catch (error) {
    return { posts, stored, error };
  }
};

describe('GameController_Civ6Mods.deleteCiv6Mod', () => {
  it('names the removed mod in smack talk (#9161)', async () => {
    const { posts, stored, mods } = await runDelete('test-mod-id');

    expect(posts).to.deep.equal([
      'A mod with id/title test-mod-id/Test Mod Title has been deleted by the admin.'
    ]);
    expect(stored).to.equal(1);
    expect(mods.map(x => x.id)).not.to.include('test-mod-id');
  });

  it('returns an error and changes nothing when the mod is not in the save', async () => {
    const { posts, stored, error } = await runDelete('not-there');

    expect(error).to.be.instanceOf(HttpResponseError);
    expect(error.statusCode).to.equal(404);
    expect(posts).to.deep.equal([]);
    expect(stored).to.equal(0);
  });
});

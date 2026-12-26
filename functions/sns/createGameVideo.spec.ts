import 'reflect-metadata';
import * as childProcess from 'child_process';
import * as fs from 'fs';
import { expect } from 'chai';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { range } from 'lodash';
import { It, Mock } from 'typemoq';
import { IGameRepository } from '../../lib/dynamoose/gameRepository';
import { IGameTurnRepository } from '../../lib/dynamoose/gameTurnRepository';
import { pydtLogger } from '../../lib/logging';
import { Game } from '../../lib/models';
import { IS3Provider } from '../../lib/s3Provider';
import { ISnsProvider } from '../../lib/snsProvider';
import { GameUtil } from '../../lib/util/gameUtil';
import { CreateGameVideo, pickFrames } from './createGameVideo';

describe('CreateGameVideo', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mutableChildProcess = require('child_process') as { execSync: unknown };
  const originals = {
    execSync: childProcess.execSync,
    warn: pydtLogger.warn,
    info: pydtLogger.info
  };
  let log: string[];
  let downloaded: number[];
  let ffmpegFails: boolean;

  beforeEach(() => {
    log = [];
    downloaded = [];
    ffmpegFails = false;
    pydtLogger.info = () => undefined;
    pydtLogger.warn = message => log.push(`warn ${message as string}`);
    mutableChildProcess.execSync = (command: string) => {
      if (ffmpegFails) {
        throw Object.assign(new Error('ffmpeg'), { stdout: '', stderr: '' });
      }

      fs.writeFileSync(/"([^"]+output\.webm)"/.exec(command)[1], 'video');
    };
  });

  afterEach(() => {
    mutableChildProcess.execSync = originals.execSync;
    pydtLogger.warn = originals.warn;
    pydtLogger.info = originals.info;
  });

  const run = async (
    message: string,
    game: Partial<Game>,
    options: { images?: number; deleteFails?: boolean } = {}
  ) => {
    const gameRepository = Mock.ofType<IGameRepository>();
    gameRepository
      .setup(x => x.get(It.isAny()))
      .returns(gameId => Promise.resolve({ gameId, finalized: true, ...game } as Game));
    gameRepository
      .setup(x => x.saveVersioned(It.isAny()))
      .returns(g => {
        log.push('save game');
        return Promise.resolve(g);
      });
    const s3 = Mock.ofType<IS3Provider>();
    s3.setup(x => x.listObjects(It.isAny(), It.isAny())).returns((_bucket, prefix) =>
      Promise.resolve({
        Contents: range(1, (options.images ?? 2) + 1).map(x => ({
          Key: `${prefix}${GameUtil.padGameTurn(x)}.png`
        }))
      })
    );
    s3.setup(x => x.getObject(It.isAny())).returns(params => {
      downloaded.push(+/(\d+)\.png$/.exec(params.Key)[1]);
      return Promise.resolve({ Body: Buffer.from('i') });
    });
    s3.setup(x => x.putObject(It.isAny(), It.isAny(), It.isAny())).returns(params => {
      log.push(`put ${params.Key}`);
      return Promise.resolve();
    });
    s3.setup(x => x.deleteObjects(It.isAny(), It.isAny())).returns((_bucket, keys) => {
      log.push(`delete ${keys.join(',')}`);
      return options.deleteFails ? Promise.reject(new Error('nope')) : Promise.resolve();
    });

    await new CreateGameVideo(
      gameRepository.object,
      Mock.ofType<IGameTurnRepository>().object,
      s3.object,
      Mock.ofType<ISnsProvider>().object
    ).execute(message);
  };

  const created = ['put g1_video/video.webm', 'save game'];
  const deleted = 'delete g1_images/000001.png,g1_images/000002.png';

  it('deletes the images once the video is saved', async () => {
    await run('g1', {});
    expect(log).to.deep.equal([...created, deleted]);
  });

  it('keeps the images if the video fails', async () => {
    ffmpegFails = true;
    const error = await run('g1', {}).catch(err => err as Error);
    expect(error).to.be.instanceOf(Error);
    expect(log).to.deep.equal([]);
  });

  it('uses every image up to 1000', () => {
    expect(pickFrames(range(1, 1001))).to.deep.equal(range(1, 1001));
  });

  it('keeps every image at both ends of longer games and skips evenly in the middle', () => {
    for (const count of [1001, 1134, 5481]) {
      const frames = pickFrames(range(1, count + 1));

      expect(frames).to.have.length(1000);
      expect(frames.slice(0, 250)).to.deep.equal(range(1, 251));
      expect(frames.slice(-250)).to.deep.equal(range(count - 249, count + 1));

      // In order, no repeats, and no gap more than one image bigger than another
      const gaps = range(250, 749).map(i => frames[i + 1] - frames[i]);
      expect(Math.min(...gaps)).to.be.at.least(1);
      expect(Math.max(...gaps) - Math.min(...gaps)).to.be.at.most(1);
    }
  });

  it('deletes the images it skipped too', async () => {
    await run('g1', {}, { images: 1500 });
    expect(downloaded).to.deep.equal(pickFrames(range(1, 1501)));
    expect(log.slice(0, 2)).to.deep.equal(created);
    expect(log[2].split(',')).to.have.length(1500);
  });

  it("doesn't fail the job if the delete fails", async () => {
    await run('g1', {}, { deleteFails: true });
    expect(log.slice(0, 3)).to.deep.equal([...created, deleted]);
    expect(log[3]).to.match(/^warn Couldn't delete/);
  });

  it('leaves an existing video alone unless asked to recreate it', async () => {
    await run('g1', { gameVideoUrl: 'x' });
    expect(log).to.deep.equal([]);
    await run('RECREATE_VIDEO:g1', { gameVideoUrl: 'x' });
    expect(log).to.deep.equal([...created, deleted]);
  });
});

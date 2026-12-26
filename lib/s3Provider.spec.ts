import 'reflect-metadata';
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { expect } from 'chai';
import { range } from 'lodash';
import { afterEach, before, describe, it } from 'mocha';
import { S3Provider } from './s3Provider';

describe('S3Provider.signedPutUrl', () => {
  // Signing is local, so fake credentials are enough (nothing is sent)
  before(() => {
    process.env.AWS_ACCESS_KEY_ID = 'AKIATESTTESTTESTTEST';
    process.env.AWS_SECRET_ACCESS_KEY = 'test-secret';
    delete process.env.AWS_SESSION_TOKEN;
    delete process.env.AWS_PROFILE;
  });

  const file = { Bucket: 'test-civx-saves', Key: 'game-id/000123.CivXSave' };
  const sign = (accelerate?: boolean) =>
    new S3Provider().signedPutUrl(
      file,
      'application/octet-stream',
      300,
      accelerate === undefined ? undefined : { accelerate }
    );

  it('signs for Transfer Acceleration by default', async () => {
    const url = new URL(await sign());

    expect(url.host).to.equal('test-civx-saves.s3-accelerate.amazonaws.com');
    expect(url.pathname).to.equal('/game-id/000123.CivXSave');
    expect(url.searchParams.get('X-Amz-Expires')).to.equal('300');
  });

  it('signs the same upload for the regular endpoint when asked', async () => {
    const accelerated = new URL(await sign(true));
    const regular = new URL(await sign(false));

    expect(regular.host).to.equal('test-civx-saves.s3.us-east-1.amazonaws.com');
    expect(regular.pathname).to.equal(accelerated.pathname);

    for (const param of ['X-Amz-Expires', 'X-Amz-SignedHeaders', 'x-amz-storage-class']) {
      expect(regular.searchParams.get(param), param).to.equal(accelerated.searchParams.get(param));
    }

    // Signed separately, since the host is part of the signature
    expect(regular.searchParams.get('X-Amz-Signature')).to.not.equal(
      accelerated.searchParams.get('X-Amz-Signature')
    );
  });
});

describe('S3Provider with more than 1000 files', () => {
  const originalSend = S3Client.prototype.send;

  const mockSend = (send: (command: unknown) => unknown) => {
    S3Client.prototype.send = (command => Promise.resolve(send(command))) as typeof originalSend;
  };

  afterEach(() => {
    S3Client.prototype.send = originalSend;
  });

  it('lists every page', async () => {
    const tokens: string[] = [];

    mockSend((command: ListObjectsV2Command) => {
      const token = command.input.ContinuationToken;
      tokens.push(token);

      return token === 'page3'
        ? { Contents: [{ Key: 'c' }], IsTruncated: false }
        : {
            Contents: [{ Key: token ? 'b' : 'a' }],
            IsTruncated: true,
            NextContinuationToken: token ? 'page3' : 'page2'
          };
    });

    const resp = await new S3Provider().listObjects('bucket', 'prefix');

    expect(resp.Contents.map(x => x.Key)).to.deep.equal(['a', 'b', 'c']);
    expect(tokens).to.deep.equal([undefined, 'page2', 'page3']);
  });

  it('returns an empty list when nothing matches', async () => {
    mockSend(() => ({ IsTruncated: false }));
    expect(await new S3Provider().listObjects('bucket', 'prefix')).to.deep.equal({ Contents: [] });
  });

  it('deletes in batches of 1000', async () => {
    const batches: string[][] = [];
    const keys = range(2500).map(x => `${x}.png`);

    mockSend((command: DeleteObjectsCommand) => {
      batches.push(command.input.Delete.Objects.map(x => x.Key));
      return {};
    });

    await new S3Provider().deleteObjects('bucket', keys);

    expect(batches.map(x => x.length)).to.deep.equal([1000, 1000, 500]);
    expect(batches.flat()).to.deep.equal(keys);
  });
});

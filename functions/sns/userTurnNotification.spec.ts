import { expect } from 'chai';
import 'reflect-metadata';
import { describe, it } from 'mocha';
import { UserTurnNotification } from './userTurnNotification';
import { IGameRepository } from '../../lib/dynamoose/gameRepository';
import { IUserRepository } from '../../lib/dynamoose/userRepository';
import { ISesProvider } from '../../lib/email/sesProvider';
import { IHttpRequestProvider } from '../../lib/httpRequestProvider';
import { IIotProvider } from '../../lib/iotProvider';
import { GAME_FLAG, Game } from '../../lib/models/game';
import { User } from '../../lib/models/user';
import { Mock, It, Times, ExpectedCallType } from 'typemoq';
import { IPrivateUserDataRepository } from '../../lib/dynamoose/privateUserDataRepository';
import { PrivateUserData } from '../../lib/models';
import { IEventsProvider } from '../../lib/eventsProvider';
import { CIV6_GAME } from '../../lib/metadata/civGames/civ6';
import { IWebPushProvider } from '../../lib/webPushProvider';

describe('UserTurnNotification', () => {
  const createMocks = (
    gameWebook?,
    userWebhook?,
    userEmail?,
    flags?: GAME_FLAG[],
    discordUserId?: string
  ) => {
    const gameRepositoryMock = Mock.ofType<IGameRepository>();
    gameRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() =>
        Promise.resolve({
          gameId: '1',
          inProgress: true,
          currentPlayerSteamId: '1',
          gameType: CIV6_GAME.id,
          displayName: 'Test Game',
          round: 10,
          webhookUrl: gameWebook,
          flags,
          players: [
            {
              steamId: '1',
              civType: 'LEADER_ALEXANDER'
            },
            {
              steamId: '2',
              civType: 'LEADER_AMANITORE'
            },
            {
              steamId: '3',
              civType: 'LEADER_CATHERINE_DE_MEDICI'
            }
          ]
        } as Game)
      );

    const userRepositoryMock = Mock.ofType<IUserRepository>();
    userRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() =>
        Promise.resolve({
          displayName: 'Test User',
          steamId: '1'
        } as User)
      );

    const pudRepositoryMock = Mock.ofType<IPrivateUserDataRepository>();
    pudRepositoryMock
      .setup(x => x.get(It.isAny(), It.isAny()))
      .returns(() =>
        Promise.resolve({
          webhookUrl: userWebhook,
          discordUserId,
          emailAddress: userEmail,
          newTurnEmails: true
        } as PrivateUserData)
      );

    const iotMock = Mock.ofType<IIotProvider>();
    const emailMock = Mock.ofType<ISesProvider>();
    const httpRequestMock = Mock.ofType<IHttpRequestProvider>();
    const eventsMock = Mock.ofType<IEventsProvider>();
    const webPushMock = Mock.ofType<IWebPushProvider>();

    return {
      utn: new UserTurnNotification(
        gameRepositoryMock.object,
        userRepositoryMock.object,
        pudRepositoryMock.object,
        iotMock.object,
        emailMock.object,
        httpRequestMock.object,
        eventsMock.object,
        webPushMock.object
      ),
      iotMock,
      emailMock,
      httpRequestMock,
      eventsMock
    };
  };

  it('should send notifications correctly on new turn', async () => {
    const mocks = createMocks('http://gamehook.com', 'http://userhook.com', 'wat@whoa.com');

    const expectedRequestBody = JSON.stringify({
      gameName: 'Test Game',
      userName: 'Test User',
      round: 10,
      civName: 'Macedon',
      leaderName: 'Alexander',
      // Duplicate "play by cloud" format
      value1: 'Test Game',
      value2: 'Test User',
      value3: 10,
      content: `It's Test User's turn in Test Game (Round 10)`,
      steamId: '1'
    });

    mocks.httpRequestMock
      .setup(x =>
        x.fetch(
          It.isValue('http://gamehook.com'),
          It.isObjectWith({
            body: expectedRequestBody
          }),
          It.isValue(true)
        )
      )
      .verifiable(Times.once(), ExpectedCallType.InSequence);

    mocks.httpRequestMock
      .setup(x =>
        x.fetch(
          It.isValue('http://userhook.com'),
          It.isObjectWith({
            body: expectedRequestBody
          }),
          It.isValue(true)
        )
      )
      .verifiable(Times.once(), ExpectedCallType.InSequence);

    await mocks.utn.execute({
      gameId: '1',
      newTurn: true
    });

    mocks.httpRequestMock.verify(
      x => x.fetch(It.isAny(), It.isAny(), It.isAny()),
      Times.exactly(2)
    );
    mocks.httpRequestMock.verifyAll();
    mocks.iotMock.verify(x => x.notifyUserClient(It.isAny()), Times.once());
    mocks.eventsMock.verify(
      x =>
        x.notifyUsers(
          It.isAny(),
          It.is(e => e.type === 'newturn' && e.gameId === '1')
        ),
      Times.once()
    );
    mocks.emailMock.verify(
      x => x.sendEmail(It.isAny(), It.isAny(), It.isAny(), It.isAny()),
      Times.once()
    );
  });

  it("labels a World Congress turn, so mail apps don't thread it into the real turn (#11220)", async () => {
    const mocks = createMocks('http://gamehook.com', undefined, 'wat@whoa.com', [
      'CIV6_CONGRESS_TURN'
    ]);

    await mocks.utn.execute({
      gameId: '1',
      newTurn: true
    });

    mocks.emailMock.verify(
      x =>
        x.sendEmail(
          It.isValue('PLAY YOUR DAMN TURN in Test Game (Round 10, World Congress)'),
          It.isAny(),
          It.isAny(),
          It.isAny()
        ),
      Times.once()
    );
    mocks.httpRequestMock.verify(
      x =>
        x.fetch(
          It.isAny(),
          It.is<RequestInit>(r =>
            (r.body as string).includes("Test User's turn in Test Game (Round 10, World Congress)")
          ),
          It.isAny()
        ),
      Times.once()
    );
  });

  it('mentions the player on Discord webhooks only, and only allows that ping (#7346)', async () => {
    const discordHook = 'https://discord.com/api/webhooks/123/abc';
    const mocks = createMocks(
      discordHook,
      'https://userhook.com',
      undefined,
      [],
      '80351110224678912'
    );
    const bodies = new Map<string, Record<string, unknown>>();

    mocks.httpRequestMock
      .setup(x => x.fetch(It.isAny(), It.isAny(), It.isAny()))
      .callback((url: string, init: RequestInit) =>
        bodies.set(url, JSON.parse(init.body as string))
      )
      .returns(() => Promise.resolve(undefined));

    await mocks.utn.execute({ gameId: '1', newTurn: true });

    expect(bodies.get(discordHook)).to.include({
      content: "<@80351110224678912> It's Test User's turn in Test Game (Round 10)",
      discordUserId: '80351110224678912'
    });
    expect(bodies.get(discordHook).allowed_mentions).to.deep.eq({
      parse: [],
      users: ['80351110224678912']
    });

    const other = bodies.get('https://userhook.com');
    expect(other.content).to.eq("It's Test User's turn in Test Game (Round 10)");
    expect(other.discordUserId).to.eq('80351110224678912');
    expect(other).not.to.have.property('allowed_mentions');
  });

  it('blocks @everyone pings on Discord webhooks even without a Discord user ID', async () => {
    const discordHook = 'https://discordapp.com/api/webhooks/123/abc';
    const mocks = createMocks(discordHook);
    let body: Record<string, unknown>;

    mocks.httpRequestMock
      .setup(x => x.fetch(It.isAny(), It.isAny(), It.isAny()))
      .callback((_url: string, init: RequestInit) => (body = JSON.parse(init.body as string)))
      .returns(() => Promise.resolve(undefined));

    await mocks.utn.execute({ gameId: '1', newTurn: true });

    expect(body.content).to.eq("It's Test User's turn in Test Game (Round 10)");
    expect(body).not.to.have.property('discordUserId');
    expect(body.allowed_mentions).to.deep.eq({ parse: [], users: [] });
  });

  it('should not try to call webhooks or send emails when not present on new turn', async () => {
    const mocks = createMocks();
    await mocks.utn.execute({
      gameId: '1',
      newTurn: true
    });

    mocks.httpRequestMock.verify(x => x.fetch(It.isAny(), It.isAny()), Times.never());
    mocks.iotMock.verify(x => x.notifyUserClient(It.isAny()), Times.once());
    mocks.eventsMock.verify(
      x =>
        x.notifyUsers(
          It.isAny(),
          It.is(e => e.type === 'newturn' && e.gameId === '1')
        ),
      Times.once()
    );
    mocks.emailMock.verify(
      x => x.sendEmail(It.isAny(), It.isAny(), It.isAny(), It.isAny()),
      Times.never()
    );
  });

  it('should send iot notify to all users when not in new turn mode', async () => {
    const mocks = createMocks();
    await mocks.utn.execute({
      gameId: '1',
      newTurn: false
    });

    mocks.httpRequestMock.verify(x => x.fetch(It.isAny(), It.isAny()), Times.never());
    mocks.iotMock.verify(x => x.notifyUserClient(It.isAny()), Times.exactly(3));
    mocks.eventsMock.verify(
      x =>
        x.notifyUsers(
          It.is(x => x.length === 3),
          It.is(e => e.type === 'newmessage' && e.gameId === '1')
        ),
      Times.once()
    );
    mocks.emailMock.verify(
      x => x.sendEmail(It.isAny(), It.isAny(), It.isAny(), It.isAny()),
      Times.never()
    );
  });
});

import 'reflect-metadata';
import { expect } from 'chai';
import * as fs from 'fs';
import { describe, it } from 'mocha';
import { Civ6SaveHandler, resolveCiv6NextTurn } from './civ6SaveHandler';
import { Game, GAME_FLAG } from '../models';
import { ActorType } from './saveHandler';

describe('Civ6SaveHandler', () => {
  it('should parse correctly', () => {
    const buffer = fs.readFileSync('testdata/saves/civ6/CATHERINE DE MEDICI 1 4000 BC.Civ6Save');
    const handler = new Civ6SaveHandler(buffer);

    expect(handler.gameSpeed).to.eq('GAMESPEED_ONLINE');
    expect(handler.gameTurn).to.eq(1);
    expect(handler.mapFile).to.eq('Pangaea.lua');
    expect(handler.mapSize).to.eq('MAPSIZE_TINY');

    expect(handler.parsedDlcs.length).to.eq(1);
    expect(handler.parsedDlcs[0]).to.eq('02A8BDDE-67EA-4D38-9540-26E685E3156E');

    expect(handler.civData.length).to.eq(4);
    expect(handler.civData[0].isCurrentTurn).to.eq(true);
    expect(handler.civData[0].leaderName).to.eq('LEADER_CATHERINE_DE_MEDICI');
    expect(handler.civData[0].password).to.be.undefined;
    expect(handler.civData[0].playerName).to.eq('Player 1');
    expect(handler.civData[0].type).to.eq(ActorType.HUMAN);
  });

  it('should update civs correctly', () => {
    const buffer = fs.readFileSync('testdata/saves/civ6/CATHERINE DE MEDICI 1 4000 BC.Civ6Save');
    let handler = new Civ6SaveHandler(buffer);

    const civ = handler.civData[0];
    civ.password = 'password';
    civ.playerName = 'playerName';
    civ.type = ActorType.AI;

    handler = new Civ6SaveHandler(handler.getData());

    expect(handler.gameSpeed).to.eq('GAMESPEED_ONLINE');
    expect(handler.gameTurn).to.eq(1);
    expect(handler.mapFile).to.eq('Pangaea.lua');
    expect(handler.mapSize).to.eq('MAPSIZE_TINY');

    expect(handler.parsedDlcs.length).to.eq(1);
    expect(handler.parsedDlcs[0]).to.eq('02A8BDDE-67EA-4D38-9540-26E685E3156E');

    expect(handler.civData.length).to.eq(4);
    expect(handler.civData[0].isCurrentTurn).to.eq(true);
    expect(handler.civData[0].leaderName).to.eq('LEADER_CATHERINE_DE_MEDICI');
    expect(handler.civData[0].password).to.eq('password');
    expect(handler.civData[0].playerName).to.eq('playerName');
    expect(handler.civData[0].type).to.eq(ActorType.AI);
  });

  it('parses BBG expanded correctly', () => {
    const buffer = fs.readFileSync('testdata/saves/civ6/VERCINGETORIX 1 4000 BC.Civ6Save');
    const handler = new Civ6SaveHandler(buffer);
    expect(handler.parsedDlcs).to.include('2A0AA96A-A31C-4CE2-87EC-09152F6F3E00');
  });

  it('should reject a truncated save instead of hanging', function () {
    // Cut off inside a compressed block; civ6-save-parser before 1.2.4 looped
    // forever on this.
    this.timeout(5000);

    const buffer = fs
      .readFileSync('testdata/saves/civ6/VERCINGETORIX 1 4000 BC.Civ6Save')
      .subarray(0, 2500);

    expect(() => new Civ6SaveHandler(buffer)).to.throw('Unexpected end of save file');
  });
});

// Four humans in turn order A, B, C, D; `current` just uploaded and `up` is active in their save
const resolve = (
  current: string,
  up: string,
  parsedRound: number,
  opts: { turnRound?: number; congress?: boolean; roundAdvancedWithoutSave?: boolean } = {}
) => {
  const players = ['A', 'B', 'C', 'D'];
  const game = {
    gameId: 'g1',
    currentPlayerSteamId: current,
    players: players.map(steamId => ({ steamId })),
    flags: opts.congress ? (['CIV6_CONGRESS_TURN'] as GAME_FLAG[]) : [],
    roundAdvancedWithoutSave: opts.roundAdvancedWithoutSave
  } as Game;

  const result = resolveCiv6NextTurn(
    game,
    opts.turnRound ?? 100,
    parsedRound,
    players.map(x => x === up)
  );

  return (
    result && {
      next: players[result.nextPlayerIndex],
      round: result.round,
      congress: result.congress,
      passedOver: result.passedOverIndexes.map(i => players[i])
    }
  );
};

describe('resolveCiv6NextTurn', () => {
  it('passes a normal turn to the next player', () => {
    expect(resolve('A', 'B', 100)).to.deep.eq({
      next: 'B',
      round: 100,
      congress: false,
      passedOver: []
    });
  });

  it('moves to the next round after the last player', () => {
    expect(resolve('D', 'A', 101)).to.deep.eq({
      next: 'A',
      round: 101,
      congress: false,
      passedOver: []
    });
  });

  it('starts a congress session when the round stays the same after the last player', () => {
    expect(resolve('D', 'A', 100)).to.deep.eq({
      next: 'A',
      round: 100,
      congress: true,
      passedOver: []
    });
  });

  it('keeps the congress flag through the session', () => {
    expect(resolve('A', 'B', 100, { congress: true })?.congress).to.eq(true);
  });

  it('ends the session at the next round', () => {
    expect(resolve('D', 'A', 101, { congress: true })).to.deep.eq({
      next: 'A',
      round: 101,
      congress: false,
      passedOver: []
    });
  });

  describe('after a skip or kick wrapped the round (forum #7045)', () => {
    it('accepts a save one round behind as the start of a congress session', () => {
      expect(resolve('A', 'B', 101, { turnRound: 102, roundAdvancedWithoutSave: true })).to.deep.eq(
        { next: 'B', round: 101, congress: true, passedOver: [] }
      );
    });

    it('still accepts the new round when there was no congress', () => {
      expect(resolve('A', 'B', 102, { turnRound: 102, roundAdvancedWithoutSave: true })).to.deep.eq(
        { next: 'B', round: 102, congress: false, passedOver: [] }
      );
    });

    it("rejects a save one round behind otherwise, since that's usually last round's file", () => {
      expect(resolve('A', 'B', 101, { turnRound: 102 })).to.eq(undefined);
    });
  });

  describe('players Civ 6 leaves out of the session (forum #8976)', () => {
    it('follows the save past a player during the session', () => {
      expect(resolve('A', 'C', 100, { congress: true })).to.deep.eq({
        next: 'C',
        round: 100,
        congress: true,
        passedOver: ['B']
      });
    });

    it('follows the save past the first player as the session starts', () => {
      expect(resolve('D', 'B', 100)).to.deep.eq({
        next: 'B',
        round: 100,
        congress: true,
        passedOver: ['A']
      });
    });

    it('follows the save past the last player as the session ends', () => {
      expect(resolve('C', 'A', 101, { congress: true })).to.deep.eq({
        next: 'A',
        round: 101,
        congress: false,
        passedOver: ['D']
      });
    });

    it('follows the save after a skip wrapped the round', () => {
      expect(resolve('A', 'C', 101, { turnRound: 102, roundAdvancedWithoutSave: true })).to.deep.eq(
        { next: 'C', round: 101, congress: true, passedOver: ['B'] }
      );
    });

    it("doesn't pass over anyone outside a session", () => {
      expect(resolve('A', 'C', 100)).to.eq(undefined);
    });

    it("doesn't pass over anyone at a normal new round", () => {
      expect(resolve('D', 'B', 101)).to.eq(undefined);
    });

    it('rejects a save where the uploader is still up', () => {
      expect(resolve('A', 'A', 100, { congress: true })).to.eq(undefined);
    });
  });
});

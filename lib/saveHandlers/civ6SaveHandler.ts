import * as civ6 from 'civ6-save-parser';
import { ActorType, CivData, NextTurn, SaveHandler } from './saveHandler';
import { CIV6_DLCS } from '../metadata/civGames/civ6';
import { Game } from '../models';
import { GameUtil } from '../util/gameUtil';
import { pydtLogger } from '../logging';

const ACTOR_TYPE_MAP = [
  { intVal: 1, actorType: ActorType.AI },
  { intVal: 3, actorType: ActorType.HUMAN }
];

export class Civ6CivData implements CivData {
  constructor(
    private wrapper,
    private parsedCiv
  ) {}

  get type() {
    if (this.parsedCiv.PLAYER_ALIVE && !this.parsedCiv.PLAYER_ALIVE.data) {
      return ActorType.DEAD;
    }

    return ACTOR_TYPE_MAP.find(x => x.intVal === this.parsedCiv.ACTOR_AI_HUMAN.data).actorType;
  }

  set type(value: ActorType) {
    if (value === ActorType.DEAD) {
      throw new Error('Setting DEAD not supported');
    }

    const intVal = ACTOR_TYPE_MAP.find(x => x.actorType === value).intVal;
    this.setValue('ACTOR_AI_HUMAN', civ6.DATA_TYPES.INTEGER, intVal);
  }

  get playerName() {
    return (this.parsedCiv.PLAYER_NAME || {}).data;
  }

  set playerName(value: string) {
    this.setValue('PLAYER_NAME', civ6.DATA_TYPES.STRING, value);
  }

  get leaderName() {
    return this.parsedCiv.LEADER_NAME.data;
  }

  get isCurrentTurn() {
    return this.parsedCiv.IS_CURRENT_TURN && !!this.parsedCiv.IS_CURRENT_TURN.data;
  }

  set isCurrentTurn(value: boolean) {
    this.setValue('IS_CURRENT_TURN', civ6.DATA_TYPES.BOOLEAN, value);
  }

  get password() {
    return (this.parsedCiv.PLAYER_PASSWORD || {}).data;
  }

  set password(value: string) {
    this.setValue('PLAYER_PASSWORD', civ6.DATA_TYPES.STRING, value);
  }

  get slotHeaderVal() {
    return this.parsedCiv.SLOT_HEADER.data;
  }

  set slotHeaderVal(newVal: number) {
    civ6.modifyChunk(this.wrapper.chunks, this.parsedCiv.SLOT_HEADER, newVal);
  }

  private setValue(markerName, dataType, value) {
    if (this.parsedCiv[markerName]) {
      if (value || value === false) {
        civ6.modifyChunk(this.wrapper.chunks, this.parsedCiv[markerName], value);
      } else {
        civ6.deleteChunk(this.wrapper.chunks, this.parsedCiv[markerName]);
        this.slotHeaderVal--;
      }
    } else if (value || value === false) {
      civ6.addChunk(
        this.wrapper.chunks,
        this.parsedCiv.LEADER_NAME,
        civ6.MARKERS.ACTOR_DATA[markerName],
        dataType,
        value
      );

      this.slotHeaderVal++;
    }
  }
}

export class Civ6SaveHandler implements SaveHandler {
  private wrapper;
  civData: CivData[];

  constructor(data: Buffer) {
    this.wrapper = civ6.parse(data);
    this.civData = this.wrapper.parsed.CIVS.map(x => new Civ6CivData(this.wrapper, x));
  }

  get gameTurn() {
    return this.wrapper.parsed.GAME_TURN.data;
  }

  get gameSpeed() {
    return this.wrapper.parsed.GAME_SPEED.data;
  }

  get mapFile() {
    return this.wrapper.parsed.MAP_FILE.data;
  }

  get mapSize() {
    return this.wrapper.parsed.MAP_SIZE.data;
  }

  get parsedDlcs() {
    const result = [];

    if (this.wrapper.parsed.MOD_BLOCK_1) {
      for (const mod of this.wrapper.parsed.MOD_BLOCK_1.data) {
        if (CIV6_DLCS.some(x => !x.community && x.id === mod.MOD_ID.data)) {
          result.push(mod.MOD_ID.data);
        }
      }
    }

    if (this.wrapper.parsed.MOD_BLOCK_2) {
      for (const mod of this.wrapper.parsed.MOD_BLOCK_2.data) {
        if (CIV6_DLCS.some(x => !!x.community && x.id === mod.MOD_ID.data?.toUpperCase())) {
          result.push(mod.MOD_ID.data?.toUpperCase());
        }
      }
    }

    return result;
  }

  setCurrentTurnIndex() {
    // Not implemented...
  }

  resolveNextTurn(game: Game, turnRound: number): NextTurn | undefined {
    const result = resolveCiv6NextTurn(
      game,
      turnRound,
      this.gameTurn,
      this.civData.map(x => !!x.isCurrentTurn)
    );

    if (!result) {
      return undefined;
    }

    const otherFlags = (game.flags || []).filter(x => x !== 'CIV6_CONGRESS_TURN');
    game.flags = result.congress ? [...otherFlags, 'CIV6_CONGRESS_TURN'] : otherFlags;

    if (result.passedOverIndexes.length) {
      pydtLogger.info(
        `Civ 6 left ${result.passedOverIndexes.map(i => game.players[i].steamId).join(', ')} out of the congress session in ${game.gameId}`
      );
    }

    return { nextPlayerIndex: result.nextPlayerIndex, round: result.round };
  }

  cleanupSave(game: Game) {
    const index = GameUtil.getCurrentPlayerIndex(game);

    for (let i = 0; i < this.civData.length; i++) {
      const curCiv = this.civData[i];

      if (i !== index && curCiv.type === ActorType.HUMAN) {
        if (curCiv.isCurrentTurn) {
          // If current turn is set for a human and it's not their turn, remove the flag
          // Fixes turn timer issue with civ 6!
          curCiv.isCurrentTurn = false;
        }
      }
    }
  }

  getData() {
    return Buffer.concat(this.wrapper.chunks);
  }
}

export interface Civ6NextTurn {
  nextPlayerIndex: number;
  round: number;
  // True while players are taking their turns in a World Congress session
  congress: boolean;
  // Humans Civ 6 left out of the congress session, so PYDT passes over them too
  passedOverIndexes: number[];
}

// Civ 6 runs a World Congress session after the last player in a round: every player takes another
// turn with the round number unchanged. PYDT can't see that coming, so it works it out from the save:
// - a save that wraps round to the first player without the round going up starts a session
// - if the turn timer or a kick (no save from the game) wrapped the round, PYDT has already counted
//   the next round, so a save one round behind starts a session too
// - Civ 6 leaves players who were skipped in the round out of the session, so during one PYDT
//   follows whichever human the save says is up
// Returns undefined when the save doesn't fit any of these, and the caller reports what's wrong.
export function resolveCiv6NextTurn(
  game: Game,
  turnRound: number,
  parsedRound: number,
  isCurrentTurn: boolean[]
): Civ6NextTurn | undefined {
  const currentIndex = GameUtil.getCurrentPlayerIndex(game);
  const expectedIndex = GameUtil.getNextPlayerIndex(game);
  const inCongress = (game.flags || []).includes('CIV6_CONGRESS_TURN');

  const evaluate = (index: number) => {
    const wrapped = index <= currentIndex;

    if (wrapped) {
      if (parsedRound === turnRound) {
        return { round: turnRound, congress: true };
      }

      if (parsedRound === turnRound + 1) {
        return { round: turnRound + 1, congress: false };
      }
    } else {
      if (parsedRound === turnRound) {
        return { round: turnRound, congress: inCongress };
      }

      if (game.roundAdvancedWithoutSave && parsedRound === turnRound - 1) {
        return { round: parsedRound, congress: true };
      }
    }

    return undefined;
  };

  if (expectedIndex < 0) {
    return undefined;
  }

  if (isCurrentTurn[expectedIndex]) {
    const result = evaluate(expectedIndex);

    return result && { ...result, nextPlayerIndex: expectedIndex, passedOverIndexes: [] };
  }

  // The expected player isn't up in the save. That's only allowed when Civ 6 left them out of a
  // congress session, and the save has to hand the turn to another human, not back to the uploader.
  const saveIndex = isCurrentTurn.findIndex(
    (current, i) =>
      current && i !== currentIndex && !!game.players[i] && GameUtil.playerIsHuman(game.players[i])
  );

  if (saveIndex < 0) {
    return undefined;
  }

  const result = evaluate(saveIndex);
  const endsCongress = inCongress && saveIndex <= currentIndex && result && !result.congress;

  if (!result || !(result.congress || endsCongress)) {
    return undefined;
  }

  const passedOverIndexes: number[] = [];

  for (let i = expectedIndex; i !== saveIndex; i = (i + 1) % game.players.length) {
    if (game.players[i] && GameUtil.playerIsHuman(game.players[i])) {
      passedOverIndexes.push(i);
    }
  }

  return { ...result, nextPlayerIndex: saveIndex, passedOverIndexes };
}

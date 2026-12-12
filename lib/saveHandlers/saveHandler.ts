import { Game } from '../models';

export interface SaveHandler {
  civData: CivData[];

  gameTurn: number;
  parsedDlcs: string[];
  gameSpeed: string;
  mapFile: string;
  mapSize: string;

  setCurrentTurnIndex(newIndex: number);
  cleanupSave(game: Game);
  getData(): Buffer;

  // For a game whose turn order the normal rules can't predict (Civ 6 World Congress): who's up next
  // and which round it is after this upload, given the round of the turn just played. May update
  // the game's flags. Undefined means use the normal rules.
  resolveNextTurn?(game: Game, turnRound: number): NextTurn | undefined;
}

export interface NextTurn {
  nextPlayerIndex: number;
  round: number;
}

export enum ActorType {
  HUMAN,
  AI,
  DEAD
}

export interface CivData {
  type: ActorType;
  playerName: string;
  password: string;
  leaderName: string;
  civName?: string;
  isCurrentTurn: boolean;
}

import { GamePlayer } from './gamePlayer';
import { Entity } from './shared';
import { TurnData } from './user';

export interface BaseGame {
  gameSpeed?: string;
  mapFile?: string;
  mapSize?: string;
  gameType: string;
  displayName: string;
  description?: string;
  webhookUrl?: string;
  dlc: string[];
  slots: number;
  humans: number;
  allowDuplicateLeaders?: boolean;
  randomOnly?: 'EITHER' | 'FORCE_RANDOM' | 'FORCE_LEADER';
  allowJoinAfterStart?: boolean;
  turnTimerMinutes?: number;
  turnTimerVacationHandling?: 'PAUSE' | 'SKIP_AFTER_TIMER' | 'SKIP_IMMEDIATELY';
  // Off (the default): the turn timer waits on a player who has asked for a substitute instead of skipping them
  turnTimerSkipSubstitutionRequested?: boolean;
  // Players can only join if their average over their last 100 turns is at most this. Unset = no limit.
  maxRecentTurnAverageMinutes?: number;
}

export type GAME_FLAG = 'CIV6_CONGRESS_TURN';

export interface Game extends Entity, BaseGame, Partial<TurnData> {
  gameId: string;
  createdBySteamId: string;
  inProgress?: boolean;
  hashedPassword?: string;
  players: GamePlayer[];
  discourseTopicId?: number;
  // Set once the host saves a turn order, after which joins stop sorting players by play time (#14513)
  turnOrderSetManually?: boolean;
  clonedFromGameId?: string;
  currentPlayerSteamId: string;
  round?: number;
  gameTurnRangeKey?: number;
  completed?: boolean;
  latestDiscoursePostNumber?: number;
  latestDiscoursePostUser?: string;
  lastTurnEndDate?: Date;
  resetGameStateOnNextUpload?: boolean;
  finalized?: boolean;
  gameVideoUrl?: string;
  dataVersion?: number;
  flags?: GAME_FLAG[];
  // Set when a skip or kick moved PYDT to the next round without a save from the game, and cleared by
  // the next upload. Civ 6 may still be in the old round, running a World Congress session.
  roundAdvancedWithoutSave?: boolean;
  // Game-type-specific state owned by that game's save handler. Opaque to
  // everything else (e.g. Civ 7 uses it to map per-age turn numbers to rounds).
  saveHandlerData?: Record<string, unknown>;
}

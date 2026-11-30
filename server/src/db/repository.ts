import type {
  DatabaseStatus,
  GameType,
  LiveGameState,
  Match,
  MatchParticipant,
  MatchStatus,
  Player,
  RallyEvent,
  ScoringMode,
  Session,
  SessionFormat,
  SessionPlayer,
  SessionStatus,
  TargetScore,
  TeamId,
} from '../../../shared/types';

export interface CreatePlayerInput {
  name: string;
  nickname?: string | null;
  skill_rating?: number | null;
  avatar_color?: string;
}

export interface UpdatePlayerInput {
  name?: string;
  nickname?: string | null;
  skill_rating?: number | null;
  avatar_color?: string;
}

export interface CreateSessionInput {
  title: string;
  format: SessionFormat;
  courts_count: number;
  scoring_mode: ScoringMode;
  target_score: TargetScore;
  win_by_two: boolean;
  location?: string | null;
  player_ids: string[];
  team_slots?: Record<string, number>;
}

export interface UpdateSessionPatch {
  title?: string;
  status?: SessionStatus;
  current_round?: number;
  ended_at?: string | null;
  players?: SessionPlayer[];
}

export interface CreateMatchInput {
  session_id?: string | null;
  round_number?: number | null;
  court_number?: number | null;
  game_type: GameType;
  scoring_mode: ScoringMode;
  target_score: TargetScore;
  win_by_two: boolean;
  status?: MatchStatus;
  team_a_name: string;
  team_b_name: string;
  participants: Array<Omit<MatchParticipant, 'match_id'>>;
  live_state?: LiveGameState | null;
}

export interface UpdateMatchPatch {
  status?: MatchStatus;
  team_a_name?: string;
  team_b_name?: string;
  team_a_score?: number;
  team_b_score?: number;
  winner_team?: TeamId | null;
  completed_at?: string | null;
  duration_seconds?: number;
  participants?: MatchParticipant[];
  live_state?: LiveGameState | null;
  rallies?: RallyEvent[];
  expected_version?: number;
}

export interface MatchFilter {
  sessionId?: string;
  status?: MatchStatus;
  playerId?: string;
}

/** Raised by `DataRepository.updateMatch` when `expected_version` does not match persisted state. */
export class VersionConflictError extends Error {
  latestMatch: Match;

  constructor(latestMatch: Match, message = 'Match was updated by another device') {
    super(message);
    this.name = 'VersionConflictError';
    this.latestMatch = latestMatch;
  }
}

/** Returns the optimistic concurrency version of a persisted match. */
export function getMatchVersion(match: Pick<Match, 'live_state' | 'rallies'>): number {
  return match.live_state?.version ?? match.rallies.length;
}

/** Throws `VersionConflictError` when a numeric `expectedVersion` mismatches `existing`. */
export function assertExpectedVersion(existing: Match, expectedVersion: unknown): void {
  if (typeof expectedVersion === 'number' && getMatchVersion(existing) !== expectedVersion) {
    throw new VersionConflictError(existing);
  }
}

/** Persistence contract implemented by `SupabaseAdapter`, `PostgresAdapter`, and `LocalJsonAdapter`. */
export interface DataRepository {
  getStatus(): Promise<DatabaseStatus>;
  listPlayers(): Promise<Player[]>;
  getPlayer(id: string): Promise<Player | null>;
  createPlayer(input: CreatePlayerInput): Promise<Player>;
  updatePlayer(id: string, input: UpdatePlayerInput): Promise<Player | null>;
  deletePlayer(id: string): Promise<boolean>;

  listSessions(): Promise<Session[]>;
  getSession(id: string): Promise<Session | null>;
  createSession(input: CreateSessionInput): Promise<Session>;
  updateSession(id: string, patch: UpdateSessionPatch): Promise<Session | null>;
  deleteSession(id: string): Promise<boolean>;

  listMatches(filter?: MatchFilter): Promise<Match[]>;
  getMatch(id: string): Promise<Match | null>;
  createMatch(input: CreateMatchInput): Promise<Match>;
  updateMatch(id: string, patch: UpdateMatchPatch): Promise<Match | null>;
  deleteMatch(id: string): Promise<boolean>;

  exportAll(): Promise<{
    exported_at: string;
    players: Player[];
    sessions: Session[];
    matches: Match[];
  }>;
}

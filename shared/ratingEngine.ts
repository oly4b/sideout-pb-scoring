import type { GameType, Match, Player } from './types';

export interface PlayerRatingState {
  rating: number | null;
  lastDelta: number | null;
  gamesPlayed: number;
  wins: number;
  losses: number;
}

export interface MatchRatingDelta {
  teamADelta: number;
  teamBDelta: number;
  playerDeltas: Record<string, number>;
}

export interface DuprRatingResult {
  ratings: Map<string, PlayerRatingState>;
  matchDeltas: Map<string, MatchRatingDelta>;
}

const BASELINE_RATING = 3.0;
const SCALE_FACTOR = 0.85;
const MIN_RATING = 2.0;
const MAX_RATING = 8.0;
export const MIN_MATCHES_FOR_RATING = 5;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clampRating(n: number): number {
  return round2(Math.min(MAX_RATING, Math.max(MIN_RATING, n)));
}

function getKFactor(gamesPlayed: number): number {
  if (gamesPlayed < 5) return 0.35;
  if (gamesPlayed < 15) return 0.22;
  return 0.12;
}

/** Formats a numeric skill rating to two decimal places, or `'NR'` when unrated. */
export function formatRating(rating: number | null | undefined): string {
  return typeof rating === 'number' && Number.isFinite(rating) ? rating.toFixed(2) : 'NR';
}

/**
 * Computes DUPR-style dynamic skill ratings across completed matches in chronological order.
 * Blends 55% match outcome and 45% point share, unlocking public ratings after `MIN_MATCHES_FOR_RATING` games.
 */
export function computeDuprRatings(
  players: Player[],
  matches: Match[],
  gameType?: GameType
): DuprRatingResult {
  const internalRatings = new Map<string, number>();
  const ratings = new Map<string, PlayerRatingState>();
  for (const p of players) {
    ratings.set(p.id, {
      rating: null,
      lastDelta: null,
      gamesPlayed: 0,
      wins: 0,
      losses: 0,
    });
  }

  const completed = matches
    .filter((m) => m.status === 'completed' && m.winner_team !== null && (!gameType || m.game_type === gameType))
    .sort((a, b) => {
      const tA = new Date(a.completed_at ?? a.started_at).getTime();
      const tB = new Date(b.completed_at ?? b.started_at).getTime();
      return tA - tB;
    });

  const matchDeltas = new Map<string, MatchRatingDelta>();

  for (const m of completed) {
    const teamAIds = m.participants.filter((p) => p.team === 'A').map((p) => p.player_id);
    const teamBIds = m.participants.filter((p) => p.team === 'B').map((p) => p.player_id);
    if (teamAIds.length === 0 || teamBIds.length === 0) continue;

    // For players without a rating yet, use their internal placement rating or court average / 3.50
    const allRatedOnCourt = [...teamAIds, ...teamBIds]
      .map((id) => ratings.get(id)?.rating ?? internalRatings.get(id))
      .filter((r): r is number => typeof r === 'number');
    const courtFallback =
      allRatedOnCourt.length > 0
        ? allRatedOnCourt.reduce((acc, r) => acc + r, 0) / allRatedOnCourt.length
        : BASELINE_RATING;

    const getEffective = (id: string) =>
      ratings.get(id)?.rating ?? internalRatings.get(id) ?? courtFallback;

    const teamARating =
      teamAIds.reduce((sum, id) => sum + getEffective(id), 0) / teamAIds.length;
    const teamBRating =
      teamBIds.reduce((sum, id) => sum + getEffective(id), 0) / teamBIds.length;

    const expectedA = 1 / (1 + Math.pow(10, -(teamARating - teamBRating) / SCALE_FACTOR));
    const expectedB = 1 - expectedA;
    // Context-aware expected point share scales with opponent rating differential
    const expectedPointShareA = 0.5 + 0.35 * (expectedA - 0.5);
    const expectedPointShareB = 1 - expectedPointShareA;

    const totalPoints = Math.max(1, m.team_a_score + m.team_b_score);
    const winA = m.winner_team === 'A' ? 1 : 0;
    const winB = m.winner_team === 'B' ? 1 : 0;

    // DUPR-style context-aware blend: 55% win surprise + 45% point-share surprise
    const perfDeltaA =
      0.55 * (winA - expectedA) + 0.45 * (m.team_a_score / totalPoints - expectedPointShareA);
    const perfDeltaB =
      0.55 * (winB - expectedB) + 0.45 * (m.team_b_score / totalPoints - expectedPointShareB);

    const playerDeltas: Record<string, number> = {};
    let sumDeltaA = 0;
    let sumDeltaB = 0;

    for (const id of teamAIds) {
      const state = ratings.get(id) ?? {
        rating: null,
        lastDelta: null,
        gamesPlayed: 0,
        wins: 0,
        losses: 0,
      };
      const k = getKFactor(state.gamesPlayed);
      const prev = internalRatings.get(id) ?? courtFallback;
      const delta = round2(k * perfDeltaA);
      const nextInternal = clampRating(prev + delta);
      const actualDelta = round2(nextInternal - prev);
      const nextGames = state.gamesPlayed + 1;
      const won = m.winner_team === 'A';
      internalRatings.set(id, nextInternal);
      ratings.set(id, {
        rating: nextGames >= MIN_MATCHES_FOR_RATING ? nextInternal : null,
        lastDelta: nextGames >= MIN_MATCHES_FOR_RATING ? actualDelta : null,
        gamesPlayed: nextGames,
        wins: state.wins + (won ? 1 : 0),
        losses: state.losses + (won ? 0 : 1),
      });
      playerDeltas[id] = actualDelta;
      sumDeltaA += actualDelta;
    }

    for (const id of teamBIds) {
      const state = ratings.get(id) ?? {
        rating: null,
        lastDelta: null,
        gamesPlayed: 0,
        wins: 0,
        losses: 0,
      };
      const k = getKFactor(state.gamesPlayed);
      const prev = internalRatings.get(id) ?? courtFallback;
      const delta = round2(k * perfDeltaB);
      const nextInternal = clampRating(prev + delta);
      const actualDelta = round2(nextInternal - prev);
      const nextGames = state.gamesPlayed + 1;
      const won = m.winner_team === 'B';
      internalRatings.set(id, nextInternal);
      ratings.set(id, {
        rating: nextGames >= MIN_MATCHES_FOR_RATING ? nextInternal : null,
        lastDelta: nextGames >= MIN_MATCHES_FOR_RATING ? actualDelta : null,
        gamesPlayed: nextGames,
        wins: state.wins + (won ? 1 : 0),
        losses: state.losses + (won ? 0 : 1),
      });
      playerDeltas[id] = actualDelta;
      sumDeltaB += actualDelta;
    }

    matchDeltas.set(m.id, {
      teamADelta: round2(sumDeltaA / teamAIds.length),
      teamBDelta: round2(sumDeltaB / teamBIds.length),
      playerDeltas,
    });
  }

  return { ratings, matchDeltas };
}

export interface SeparateDuprRatings {
  doubles: DuprRatingResult;
  singles: DuprRatingResult;
}

/** Computes completely independent DUPR-style ratings for doubles and singles matches. */
export function computeSeparateDuprRatings(
  players: Player[],
  matches: Match[]
): SeparateDuprRatings {
  return {
    doubles: computeDuprRatings(players, matches, 'doubles'),
    singles: computeDuprRatings(players, matches, 'singles'),
  };
}

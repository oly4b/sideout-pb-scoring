import { describe, expect, it } from 'vitest';
import {
  computeDuprRatings,
  formatRating,
  MIN_MATCHES_FOR_RATING,
} from './ratingEngine';
import type { Match, Player } from './types';

const makePlayer = (id: string, name: string): Player => ({
  id,
  name,
  skill_rating: null,
  avatar_color: '#1D4ED8',
  created_at: '2026-11-26T00:00:00Z',
});

const makeMatch = (id: string, seq: number, scoreA: number, scoreB: number): Match => ({
  id,
  session_id: null,
  round_number: null,
  court_number: null,
  game_type: 'doubles',
  scoring_mode: 'side_out',
  target_score: 11,
  win_by_two: true,
  status: 'completed',
  team_a_name: 'Team A',
  team_b_name: 'Team B',
  team_a_score: scoreA,
  team_b_score: scoreB,
  winner_team: scoreA > scoreB ? 'A' : 'B',
  started_at: `2026-11-26T0${seq}:00:00Z`,
  completed_at: `2026-11-26T0${seq}:15:00Z`,
  duration_seconds: 900,
  participants: [
    { match_id: id, player_id: 'a1', team: 'A', starting_side: 'right' },
    { match_id: id, player_id: 'a2', team: 'A', starting_side: 'left' },
    { match_id: id, player_id: 'b1', team: 'B', starting_side: 'right' },
    { match_id: id, player_id: 'b2', team: 'B', starting_side: 'left' },
  ],
  rallies: [],
  live_state: null,
});

describe('ratingEngine', () => {
  it('keeps players with no completed matches unrated (NR)', () => {
    const players = [makePlayer('p1', 'Alice'), makePlayer('p2', 'Bob')];
    const result = computeDuprRatings(players, []);
    expect(result.ratings.get('p1')?.rating).toBeNull();
    expect(result.ratings.get('p2')?.rating).toBeNull();
    expect(formatRating(result.ratings.get('p1')?.rating)).toBe('NR');
  });

  it('keeps a player unrated (NR) after 3 games, before reaching the 5-match threshold', () => {
    const players = [
      makePlayer('a1', 'A1'),
      makePlayer('a2', 'A2'),
      makePlayer('b1', 'B1'),
      makePlayer('b2', 'B2'),
    ];
    const threeMatches = [
      makeMatch('m1', 1, 11, 5),
      makeMatch('m2', 2, 11, 7),
      makeMatch('m3', 3, 9, 11),
    ];

    const result = computeDuprRatings(players, threeMatches);
    expect(MIN_MATCHES_FOR_RATING).toBe(5);
    expect(result.ratings.get('a1')?.gamesPlayed).toBe(3);
    expect(result.ratings.get('a1')?.rating).toBeNull();
    expect(formatRating(result.ratings.get('a1')?.rating)).toBe('NR');
  });

  it('unlocks rating with margin sensitivity once 5 matches are completed', () => {
    const players = [
      makePlayer('a1', 'A1'),
      makePlayer('a2', 'A2'),
      makePlayer('b1', 'B1'),
      makePlayer('b2', 'B2'),
    ];
    const fiveMatches = [
      makeMatch('m1', 1, 11, 3),
      makeMatch('m2', 2, 11, 4),
      makeMatch('m3', 3, 11, 5),
      makeMatch('m4', 4, 11, 4),
      makeMatch('m5', 5, 11, 2),
    ];

    const result = computeDuprRatings(players, fiveMatches);
    const a1 = result.ratings.get('a1')!;
    const b1 = result.ratings.get('b1')!;
    expect(a1.gamesPlayed).toBe(5);
    expect(a1.rating).toBeGreaterThan(3.0);
    expect(b1.rating).toBeLessThan(3.0);
    expect(a1.lastDelta).toBeGreaterThan(0);
    expect(b1.lastDelta).toBeLessThan(0);
  });

  it('computes doubles and singles ratings independently', () => {
    const players = [
      makePlayer('a1', 'A1'),
      makePlayer('a2', 'A2'),
      makePlayer('b1', 'B1'),
      makePlayer('b2', 'B2'),
    ];

    const doublesMatches = [1, 2, 3, 4, 5].map((i) => makeMatch(`d${i}`, i, 11, 4));
    const singlesMatches: Match[] = [1, 2, 3, 4, 5].map((i) => ({
      ...makeMatch(`s${i}`, 10 + i, 4, 11),
      game_type: 'singles',
      participants: [
        { match_id: `s${i}`, player_id: 'a1', team: 'A', starting_side: 'right' },
        { match_id: `s${i}`, player_id: 'b1', team: 'B', starting_side: 'right' },
      ],
    }));

    const allMatches = [...doublesMatches, ...singlesMatches];
    const doublesRes = computeDuprRatings(players, allMatches, 'doubles');
    const singlesRes = computeDuprRatings(players, allMatches, 'singles');

    // a1 won 5 doubles matches (> 3.0) and lost 5 singles matches (< 3.0)
    expect(doublesRes.ratings.get('a1')!.gamesPlayed).toBe(5);
    expect(doublesRes.ratings.get('a1')!.rating).toBeGreaterThan(3.0);
    expect(singlesRes.ratings.get('a1')!.gamesPlayed).toBe(5);
    expect(singlesRes.ratings.get('a1')!.rating).toBeLessThan(3.0);

    // a2 only played doubles, so singles remains NR
    expect(doublesRes.ratings.get('a2')!.rating).toBeGreaterThan(3.0);
    expect(singlesRes.ratings.get('a2')!.gamesPlayed).toBe(0);
    expect(singlesRes.ratings.get('a2')!.rating).toBeNull();
  });

  it('rewards upsets over higher-rated opponents more than narrow wins over lower-rated opponents', () => {
    const players = ['fav', 'dog', 'f1', 'f2', 'f3', 'f4', 'f5'].map((id) => ({
      id,
      name: id,
      skill_rating: null,
      avatar_color: '#1D4ED8',
      created_at: new Date().toISOString(),
    }));
    const mk = (id: string, sec: number, pA: string, pB: string, sA: number, sB: number): Match => ({
      id,
      session_id: null,
      round_number: null,
      court_number: null,
      game_type: 'singles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: pA,
      team_b_name: pB,
      team_a_score: sA,
      team_b_score: sB,
      winner_team: sA > sB ? 'A' : 'B',
      started_at: new Date(1700000000000 + sec * 1000).toISOString(),
      completed_at: new Date(1700000000000 + sec * 1000).toISOString(),
      duration_seconds: 300,
      participants: [
        { match_id: id, player_id: pA, team: 'A', starting_side: 'right' },
        { match_id: id, player_id: pB, team: 'B', starting_side: 'right' },
      ],
      rallies: [],
      live_state: null,
    });

    // fav wins 5 dominant games, dog loses 5 dominant games
    const warmup: Match[] = [
      ...[1, 2, 3, 4, 5].map((i) => mk(`w_f${i}`, i, 'fav', `f${i}`, 11, 2)),
      ...[1, 2, 3, 4, 5].map((i) => mk(`w_d${i}`, 10 + i, `f${i}`, 'dog', 11, 2)),
    ];
    const before = computeDuprRatings(players, warmup, 'singles').ratings;
    const favBefore = before.get('fav')!.rating!;
    const dogBefore = before.get('dog')!.rating!;
    expect(favBefore).toBeGreaterThan(dogBefore);

    // Narrow 11-9 win by heavy favorite -> underdog actually outperforms expected point share
    const narrowFavWin = computeDuprRatings(
      players,
      [...warmup, mk('narrow', 30, 'fav', 'dog', 11, 9)],
      'singles'
    ).matchDeltas.get('narrow')!;
    const upsetWin = computeDuprRatings(
      players,
      [...warmup, mk('upset', 30, 'dog', 'fav', 11, 5)],
      'singles'
    ).matchDeltas.get('upset')!;
    expect(upsetWin.playerDeltas.dog).toBeGreaterThan(narrowFavWin.playerDeltas.fav);
  });
});

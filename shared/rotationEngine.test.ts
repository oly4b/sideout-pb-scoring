import { describe, expect, it } from 'vitest';
import {
  generateNextRound,
  getTournamentRoundStageLabels,
  getTournamentStatus,
  sortTournamentStandings,
} from './rotationEngine';
import { computeStandings } from './statsEngine';
import type { Match, Player, SessionPlayer } from './types';

function makePlayers(count: number): SessionPlayer[] {
  return Array.from({ length: count }, (_, i) => ({
    session_id: 's1',
    player_id: `p${i + 1}`,
    team_slot: Math.floor(i / 2),
    check_in_order: i,
    active: true,
  }));
}

describe('rotationEngine', () => {
  it('assigns 2 courts and rotates sit-outs fairly with 10 players', () => {
    const players = makePlayers(10);
    const r1 = generateNextRound({
      format: 'rotating_partners',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: [],
      nextRoundNumber: 1,
    });

    expect(r1.matches).toHaveLength(2);
    expect(r1.sitting_out).toHaveLength(2);

    const prevMatches: Match[] = r1.matches.map((pm, idx) => ({
      id: `m${idx}`,
      session_id: 's1',
      round_number: 1,
      court_number: pm.court_number,
      game_type: 'doubles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: 'A',
      team_b_name: 'B',
      team_a_score: 11,
      team_b_score: 7,
      winner_team: 'A',
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      duration_seconds: 600,
      participants: [
        { match_id: `m${idx}`, player_id: pm.teamA[0], team: 'A', starting_side: 'right' },
        { match_id: `m${idx}`, player_id: pm.teamA[1], team: 'A', starting_side: 'left' },
        { match_id: `m${idx}`, player_id: pm.teamB[0], team: 'B', starting_side: 'right' },
        { match_id: `m${idx}`, player_id: pm.teamB[1], team: 'B', starting_side: 'left' },
      ],
      rallies: [],
      live_state: null,
    }));

    const r2 = generateNextRound({
      format: 'rotating_partners',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: prevMatches,
      nextRoundNumber: 2,
    });

    // Players who sat out in round 1 MUST play in round 2
    const r2Playing = new Set(r2.matches.flatMap((m) => [...m.teamA, ...m.teamB]));
    for (const satOut of r1.sitting_out) {
      expect(r2Playing.has(satOut)).toBe(true);
    }
  });

  it('promotes Court 2 winners to Court 1 in King of the Court', () => {
    const players = makePlayers(8);
    const prevMatches: Match[] = [
      {
        id: 'c1',
        session_id: 's1',
        round_number: 1,
        court_number: 1,
        game_type: 'doubles',
        scoring_mode: 'side_out',
        target_score: 11,
        win_by_two: true,
        status: 'completed',
        team_a_name: 'A',
        team_b_name: 'B',
        team_a_score: 11,
        team_b_score: 5,
        winner_team: 'A',
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        duration_seconds: 500,
        participants: [
          { match_id: 'c1', player_id: 'p1', team: 'A', starting_side: 'right' },
          { match_id: 'c1', player_id: 'p2', team: 'A', starting_side: 'left' },
          { match_id: 'c1', player_id: 'p3', team: 'B', starting_side: 'right' },
          { match_id: 'c1', player_id: 'p4', team: 'B', starting_side: 'left' },
        ],
        rallies: [],
        live_state: null,
      },
      {
        id: 'c2',
        session_id: 's1',
        round_number: 1,
        court_number: 2,
        game_type: 'doubles',
        scoring_mode: 'side_out',
        target_score: 11,
        win_by_two: true,
        status: 'completed',
        team_a_name: 'A',
        team_b_name: 'B',
        team_a_score: 8,
        team_b_score: 11,
        winner_team: 'B',
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        duration_seconds: 500,
        participants: [
          { match_id: 'c2', player_id: 'p5', team: 'A', starting_side: 'right' },
          { match_id: 'c2', player_id: 'p6', team: 'A', starting_side: 'left' },
          { match_id: 'c2', player_id: 'p7', team: 'B', starting_side: 'right' },
          { match_id: 'c2', player_id: 'p8', team: 'B', starting_side: 'left' },
        ],
        rallies: [],
        live_state: null,
      },
    ];

    const r2 = generateNextRound({
      format: 'king_of_court',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: prevMatches,
      nextRoundNumber: 2,
    });

    const court1Players = new Set([...r2.matches[0].teamA, ...r2.matches[0].teamB]);
    // Court 1 winners (p1, p2) + Court 2 winners (p7, p8) should now play on Court 1
    expect(court1Players).toEqual(new Set(['p1', 'p2', 'p7', 'p8']));
  });

  it('supports 1v1 singles rotation with minimum 3 players and fair sit-outs', () => {
    const players = makePlayers(3);
    const r1 = generateNextRound({
      format: 'singles',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: [],
      nextRoundNumber: 1,
    });

    expect(r1.matches).toHaveLength(1);
    expect(r1.matches[0].teamA).toHaveLength(1);
    expect(r1.matches[0].teamB).toHaveLength(1);
    expect(r1.sitting_out).toHaveLength(1);

    const makeSinglesMatch = (
      id: string,
      roundNumber: number,
      pA: string,
      pB: string
    ): Match => ({
      id,
      session_id: 's1',
      round_number: roundNumber,
      court_number: 1,
      game_type: 'singles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: pA,
      team_b_name: pB,
      team_a_score: 11,
      team_b_score: 6,
      winner_team: 'A',
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      duration_seconds: 300,
      participants: [
        { match_id: id, player_id: pA, team: 'A', starting_side: 'right' },
        { match_id: id, player_id: pB, team: 'B', starting_side: 'right' },
      ],
      rallies: [],
      live_state: null,
    });

    const m1 = makeSinglesMatch('m1', 1, r1.matches[0].teamA[0], r1.matches[0].teamB[0]);
    const r2 = generateNextRound({
      format: 'singles',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: [m1],
      nextRoundNumber: 2,
    });

    expect(r2.matches).toHaveLength(1);
    const r2Playing = new Set([...r2.matches[0].teamA, ...r2.matches[0].teamB]);
    expect(r2Playing.has(r1.sitting_out[0])).toBe(true);

    const m2 = makeSinglesMatch('m2', 2, r2.matches[0].teamA[0], r2.matches[0].teamB[0]);
    const r3 = generateNextRound({
      format: 'singles',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: [m1, m2],
      nextRoundNumber: 3,
    });

    // After 3 rounds, all 3 players should have sat out once each
    const satOutSet = new Set([r1.sitting_out[0], r2.sitting_out[0], r3.sitting_out[0]]);
    expect(satOutSet.size).toBe(3);
  });

  it('assigns 2 courts in 1v1 singles with 5 players', () => {
    const players = makePlayers(5);
    const r1 = generateNextRound({
      format: 'singles',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: [],
      nextRoundNumber: 1,
    });

    expect(r1.matches).toHaveLength(2);
    expect(r1.sitting_out).toHaveLength(1);
    for (const m of r1.matches) {
      expect(m.teamA).toHaveLength(1);
      expect(m.teamB).toHaveLength(1);
    }
  });

  it('allows 1 of 3 singles players to sit out for 1 game and matches remaining 2', () => {
    const players = makePlayers(3).map((p, idx) =>
      idx === 0 ? { ...p, active: false } : p
    );
    const r1 = generateNextRound({
      format: 'singles',
      courtsCount: 1,
      sessionPlayers: players,
      previousMatches: [],
      nextRoundNumber: 1,
    });

    expect(r1.matches).toHaveLength(1);
    expect(new Set([...r1.matches[0].teamA, ...r1.matches[0].teamB])).toEqual(
      new Set(['p2', 'p3'])
    );
  });

  it('runs Round Robin into Seeded Double Elimination with Grand Final reset', () => {
    const players = makePlayers(4); // 4 singles players -> 3 RR rounds, then 4-seed DE
    const allMatches: Match[] = [];

    const toMatch = (
      id: string,
      roundNumber: number,
      courtNumber: number,
      teamA: string[],
      teamB: string[],
      winner: 'A' | 'B'
    ): Match => ({
      id,
      session_id: 's_tourney',
      round_number: roundNumber,
      court_number: courtNumber,
      game_type: 'singles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: teamA.join('&'),
      team_b_name: teamB.join('&'),
      team_a_score: winner === 'A' ? 11 : 7,
      team_b_score: winner === 'B' ? 11 : 7,
      winner_team: winner,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      duration_seconds: 300,
      participants: [
        ...teamA.map((pid) => ({ match_id: id, player_id: pid, team: 'A' as const, starting_side: 'right' as const })),
        ...teamB.map((pid) => ({ match_id: id, player_id: pid, team: 'B' as const, starting_side: 'right' as const })),
      ],
      rallies: [],
      live_state: null,
    });

    // Round Robin: Rounds 1..3 (lower player index always wins -> p1=3-0, p2=2-1, p3=1-2, p4=0-3)
    for (let r = 1; r <= 3; r++) {
      const prop = generateNextRound({
        format: 'singles_tournament',
        courtsCount: 2,
        sessionPlayers: players,
        previousMatches: allMatches,
        nextRoundNumber: r,
      });
      expect(prop.matches).toHaveLength(2);
      prop.matches.forEach((pm, idx) => {
        const winner = pm.teamA[0] < pm.teamB[0] ? 'A' : 'B';
        allMatches.push(toMatch(`rr_${r}_${idx}`, r, pm.court_number, pm.teamA, pm.teamB, winner));
      });
    }

    // DE Round 4: Seed 1 (p1) vs Seed 4 (p4), Seed 2 (p2) vs Seed 3 (p3)
    const de4 = generateNextRound({
      format: 'singles_tournament',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: allMatches,
      nextRoundNumber: 4,
    });
    expect(de4.matches).toHaveLength(2);
    expect(de4.matches[0].teamA).toEqual(['p1']);
    expect(de4.matches[0].teamB).toEqual(['p4']);
    expect(de4.matches[1].teamA).toEqual(['p2']);
    expect(de4.matches[1].teamB).toEqual(['p3']);
    // p1 beats p4, p2 beats p3
    allMatches.push(toMatch('de4_1', 4, 1, ['p1'], ['p4'], 'A'));
    allMatches.push(toMatch('de4_2', 4, 2, ['p2'], ['p3'], 'A'));

    // DE Round 5: Winners Final (p1 vs p2) + Losers R1 (p3 vs p4)
    const de5 = generateNextRound({
      format: 'singles_tournament',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: allMatches,
      nextRoundNumber: 5,
    });
    expect(de5.matches).toHaveLength(2);
    allMatches.push(toMatch('de5_1', 5, 1, de5.matches[0].teamA, de5.matches[0].teamB, 'A')); // p1 wins WF
    allMatches.push(toMatch('de5_2', 5, 2, de5.matches[1].teamA, de5.matches[1].teamB, 'A')); // p3 eliminates p4

    // DE Round 6: Losers Final (p2 vs p3)
    const de6 = generateNextRound({
      format: 'singles_tournament',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: allMatches,
      nextRoundNumber: 6,
    });
    expect(de6.matches).toHaveLength(1);
    allMatches.push(toMatch('de6_1', 6, 1, de6.matches[0].teamA, de6.matches[0].teamB, 'A')); // p2 wins LF

    // DE Round 7: Grand Final (p1 [0L] vs p2 [1L])
    const de7 = generateNextRound({
      format: 'singles_tournament',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: allMatches,
      nextRoundNumber: 7,
    });
    expect(de7.matches).toHaveLength(1);
    expect(de7.matches[0].teamA).toEqual(['p1']);
    expect(de7.matches[0].teamB).toEqual(['p2']);

    // p2 upsets p1 -> triggers Grand Final Reset!
    allMatches.push(toMatch('de7_1', 7, 1, ['p1'], ['p2'], 'B'));
    const de8 = generateNextRound({
      format: 'singles_tournament',
      courtsCount: 2,
      sessionPlayers: players,
      previousMatches: allMatches,
      nextRoundNumber: 8,
    });
    expect(de8.matches).toHaveLength(1);

    // p2 wins Reset -> p2 is Champion!
    allMatches.push(toMatch('de8_1', 8, 1, de8.matches[0].teamA, de8.matches[0].teamB, 'B'));
    const status = getTournamentStatus({
      format: 'singles_tournament',
      sessionPlayers: players,
      previousMatches: allMatches,
      currentRound: 8,
    });
    expect(status.phase).toBe('completed');
    expect(status.champion?.members).toEqual(['p2']);

    const r1Labels = getTournamentRoundStageLabels({
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      roundNumber: 1,
    });
    expect(r1Labels?.roundLabel.en).toBe('Round Robin');

    const r4Labels = getTournamentRoundStageLabels({
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      roundNumber: 4,
    });
    expect(r4Labels?.matchLabels.get('de4_1')?.en).toBe('Upper Semis');

    const r5Labels = getTournamentRoundStageLabels({
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      roundNumber: 5,
    });
    expect(r5Labels?.matchLabels.get('de5_1')?.en).toBe('Upper Final');
    expect(r5Labels?.matchLabels.get('de5_2')?.en).toBe('Lower Semis');

    const r6Labels = getTournamentRoundStageLabels({
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      roundNumber: 6,
    });
    expect(r6Labels?.matchLabels.get('de6_1')?.en).toBe('Lower Final');

    const r7Labels = getTournamentRoundStageLabels({
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      roundNumber: 7,
    });
    expect(r7Labels?.matchLabels.get('de7_1')?.en).toBe('Grand Final');

    const r8Labels = getTournamentRoundStageLabels({
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      roundNumber: 8,
    });
    expect(r8Labels?.matchLabels.get('de8_1')?.en).toBe('Grand Final Reset');

    const playerObjs: Player[] = players.map((sp, i) => ({
      id: sp.player_id,
      name: `Player ${i + 1}`,
      skill_rating: null,
      avatar_color: '#000',
      created_at: new Date().toISOString(),
    }));
    const rawStandings = computeStandings(playerObjs, allMatches);
    const bracketStandings = sortTournamentStandings(rawStandings, {
      format: 'singles_tournament',
      sessionPlayers: players,
      matches: allMatches,
      currentRound: 8,
    });
    expect(bracketStandings.map((s) => s.player_id)).toEqual(['p2', 'p1', 'p3', 'p4']);
  });

  it('breaks Round Robin ties by head-to-head record and prevents consecutive sit-outs on 5-player doubles', () => {
    const players = makePlayers(5);
    const prevMatches: Match[] = [];
    const satOutHistory: string[] = [];

    for (let r = 1; r <= 4; r++) {
      const prop = generateNextRound({
        format: 'rotating_partners',
        courtsCount: 1,
        sessionPlayers: players,
        previousMatches: prevMatches,
        nextRoundNumber: r,
      });
      expect(prop.sitting_out).toHaveLength(1);
      if (satOutHistory.length > 0) {
        expect(prop.sitting_out[0]).not.toBe(satOutHistory[satOutHistory.length - 1]);
      }
      satOutHistory.push(prop.sitting_out[0]);
      prevMatches.push({
        id: `rp_${r}`,
        session_id: 's_fair',
        round_number: r,
        court_number: 1,
        game_type: 'doubles',
        scoring_mode: 'side_out',
        target_score: 11,
        win_by_two: true,
        status: 'completed',
        team_a_name: 'A',
        team_b_name: 'B',
        team_a_score: 11,
        team_b_score: 7,
        winner_team: 'A',
        started_at: new Date().toISOString(),
        completed_at: new Date().toISOString(),
        duration_seconds: 300,
        participants: [
          ...prop.matches[0].teamA.map((pid) => ({
            match_id: `rp_${r}`,
            player_id: pid,
            team: 'A' as const,
            starting_side: 'right' as const,
          })),
          ...prop.matches[0].teamB.map((pid) => ({
            match_id: `rp_${r}`,
            player_id: pid,
            team: 'B' as const,
            starting_side: 'right' as const,
          })),
        ],
        rallies: [],
        live_state: null,
      });
    }

    const tPlayers = makePlayers(4);
    const mkRR = (id: string, round: number, a: string, b: string, sa: number, sb: number): Match => ({
      id,
      session_id: 's_h2h',
      round_number: round,
      court_number: 1,
      game_type: 'singles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: a,
      team_b_name: b,
      team_a_score: sa,
      team_b_score: sb,
      winner_team: sa > sb ? 'A' : 'B',
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      duration_seconds: 300,
      participants: [
        { match_id: id, player_id: a, team: 'A', starting_side: 'right' },
        { match_id: id, player_id: b, team: 'B', starting_side: 'right' },
      ],
      rallies: [],
      live_state: null,
    });
    const rrMatches = [
      mkRR('m1', 1, 'p1', 'p2', 9, 11), // p2 beats p1
      mkRR('m2', 1, 'p3', 'p4', 5, 11), // p4 beats p3
      mkRR('m3', 2, 'p1', 'p3', 11, 2), // p1 +7
      mkRR('m4', 2, 'p2', 'p4', 11, 9), // p2 +4
      mkRR('m5', 3, 'p1', 'p4', 11, 2), // p1 +16 total
      mkRR('m6', 3, 'p2', 'p3', 9, 11), // p2 +2 total (both 2-1, p2 wins H2H)
    ];
    const status = getTournamentStatus({
      format: 'singles_tournament',
      sessionPlayers: tPlayers,
      previousMatches: rrMatches,
      currentRound: 3,
    });
    expect(status.teams[0].members).toEqual(['p2']);
    expect(status.teams[1].members).toEqual(['p1']);
  });
});

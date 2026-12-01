import { describe, expect, it } from 'vitest';
import {
  computeMatchAnalytics,
  computePlayerSkillProfiles,
  createInitialLiveState,
  recordRally,
  startNextBo3Game,
  tagRallyOutcome,
} from './pickleballEngine';
import {
  computeDetailedSituationalSplits,
  computeObjectiveSlugging,
  computeRallyCadence,
  computeWilsonInterval,
  estimateWinProbability,
} from './statsEngine';
import type { Match, RallyEvent } from './types';

describe('statsEngine', () => {
  it('filters ball-retrieval/timeout spikes and IQR outliers in computeRallyCadence', () => {
    const base = Date.parse('2026-12-01T10:00:00.000Z');
    const mkRally = (
      seq: number,
      offsetSec: number,
      extra?: Partial<RallyEvent>
    ): RallyEvent => ({
      id: `r_${seq}`,
      match_id: 'm1',
      seq,
      rally_winner: 'A',
      event_type: 'point',
      serving_team: 'A',
      server_number: 1,
      team_a_score: seq,
      team_b_score: 0,
      callout: `${seq} - 0`,
      created_at: new Date(base + offsetSec * 1000).toISOString(),
      ...extra,
    });

    const rallies: RallyEvent[] = [
      mkRally(1, 0),
      mkRally(2, 10), // +10s
      mkRally(3, 22), // +12s
      mkRally(4, 33), // +11s
      mkRally(5, 110, { cadence_note: 'ball_retrieval', delay_flag: true }), // +77s outlier
      mkRally(6, 121), // +11s
    ];

    const cadence = computeRallyCadence(rallies);
    expect(cadence.rawCount).toBe(5);
    expect(cadence.delayCount).toBe(1);
    expect(cadence.cleanCount).toBe(4);
    expect(cadence.rawAvgSec).toBeGreaterThan(20);
    expect(cadence.cleanAvgSec).toBe(11);
    expect(cadence.medianCadenceSec).toBe(11);
    expect(cadence.rollingMedianSec).toBe(11);
  });

  it('computes Wilson intervals and Markov/Monte Carlo win probabilities with sensitivity', () => {
    const small = computeWilsonInterval(2, 2);
    expect(small.ratePct).toBe(100);
    expect(small.lowerPct).toBeLessThan(40);
    expect(small.posteriorMeanPct).toBe(75);

    const large = computeWilsonInterval(40, 50);
    expect(large.ratePct).toBe(80);
    expect(large.lowerPct).toBeGreaterThan(65);
    expect(large.upperPct).toBeLessThan(90);

    const prob = estimateWinProbability({
      scoreA: 9,
      scoreB: 7,
      servingTeam: 'A',
      serverNumber: 1,
      targetScore: 11,
      winByTwo: true,
      pointCap: 15,
      scoringMode: 'side_out',
      gameType: 'doubles',
      pServeWinA: 0.55,
      pServeWinB: 0.5,
      monteCarloTrials: 600,
    });

    expect(prob.fromStartProbA).toBeGreaterThan(50);
    expect(prob.currentProbA).toBeGreaterThan(prob.fromStartProbA);
    expect(prob.monteCarloProbA).toBeGreaterThan(60);
    expect(prob.deltaPlus5PctServeHoldA).toBeGreaterThan(0);
    expect(prob.deltaPlus5PctReturnBreakA).toBeGreaterThan(0);
  });

  it('computes detailed situational splits (tied, trailing, comeback, post-side-out, pressure)', () => {
    let s = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'side_out',
      targetScore: 5,
      winByTwo: false,
      initialServingTeam: 'A',
      teamAPlayers: ['pA', null],
      teamBPlayers: ['pB', null],
    });
    // pA loses serve at 0-0 -> pB scores 0-2 -> pA sides out and comes back to win 5-2
    s = recordRally(s, 'B', 'm_split'); // 0-0 tied -> side_out to B
    s = recordRally(s, 'B', 'm_split'); // post-side-out, tied 0-0 -> 0-1
    s = recordRally(s, 'B', 'm_split'); // trailing 0-1 -> 0-2
    s = recordRally(s, 'A', 'm_split'); // trailing 0-2 -> side_out to A
    for (let i = 0; i < 5; i++) s = recordRally(s, 'A', 'm_split'); // 1-2..5-2

    const match: Match = {
      id: 'm_split',
      session_id: null,
      round_number: null,
      court_number: null,
      game_type: 'singles',
      scoring_mode: 'side_out',
      target_score: 5,
      win_by_two: false,
      status: 'completed',
      team_a_name: 'pA',
      team_b_name: 'pB',
      team_a_score: s.teamAScore,
      team_b_score: s.teamBScore,
      winner_team: s.winnerTeam,
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      duration_seconds: 180,
      participants: [
        { match_id: 'm_split', player_id: 'pA', team: 'A', starting_side: 'right' },
        { match_id: 'm_split', player_id: 'pB', team: 'B', starting_side: 'right' },
      ],
      rallies: s.rallies,
      live_state: s,
    };

    const splits = computeDetailedSituationalSplits('pA', [match]);
    expect(splits.tiedRallies.total).toBeGreaterThanOrEqual(2);
    expect(splits.trailingRallies.total).toBeGreaterThanOrEqual(3);
    expect(splits.deficitComebackMatches).toEqual({ won: 1, total: 1 });
    expect(splits.postSideOutRallies.total).toBe(2);
    expect(splits.pressureServe.total).toBeGreaterThan(0);
  });

  it('computes Objective Slugging% (SLG%) across direct finishes, standard wins, losses, N=0, and Bo3/mixed modes', () => {
    // N = 0 safe handling
    expect(computeObjectiveSlugging([], 'A')).toEqual({
      sluggingPct: null,
      directFinishCount: 0,
      standardWinCount: 0,
      totalBases: 0,
      sluggingSampleSize: 0,
    });

    // Base weights: winner/ace = 2, null/net/out/service_fault won = 1, loss = 0
    const teamARallies: Array<Pick<RallyEvent, 'rally_winner' | 'outcome_tag'>> = [
      { rally_winner: 'A', outcome_tag: 'winner' }, // 2
      { rally_winner: 'A', outcome_tag: 'ace' }, // 2
      { rally_winner: 'A', outcome_tag: null }, // 1
      { rally_winner: 'A', outcome_tag: 'net' }, // 1
      { rally_winner: 'A', outcome_tag: 'out' }, // 1
      { rally_winner: 'A', outcome_tag: 'service_fault' }, // 1
      { rally_winner: 'B', outcome_tag: 'winner' }, // 0 for A
      { rally_winner: 'B', outcome_tag: 'net' }, // 0 for A
    ];
    const slgA = computeObjectiveSlugging(teamARallies, 'A');
    expect(slgA).toEqual({
      sluggingPct: 100, // (2+2+1+1+1+1)/8 = 8/8 = 100.0%
      directFinishCount: 2,
      standardWinCount: 4,
      totalBases: 8,
      sluggingSampleSize: 8,
    });

    // Equal 50% win rate comparison: direct-finish team > error-driven team
    const finishHeavy = computeObjectiveSlugging(
      [
        { rally_winner: 'A', outcome_tag: 'winner' },
        { rally_winner: 'A', outcome_tag: 'ace' },
        { rally_winner: 'B', outcome_tag: null },
        { rally_winner: 'B', outcome_tag: null },
      ],
      'A'
    );
    const errorDriven = computeObjectiveSlugging(
      [
        { rally_winner: 'A', outcome_tag: 'out' },
        { rally_winner: 'A', outcome_tag: 'net' },
        { rally_winner: 'B', outcome_tag: null },
        { rally_winner: 'B', outcome_tag: null },
      ],
      'A'
    );
    expect(finishHeavy.sluggingPct).toBe(100);
    expect(errorDriven.sluggingPct).toBe(50);
    expect(finishHeavy.sluggingPct!).toBeGreaterThan(errorDriven.sluggingPct!);

    // Multi-game Bo3 + mixed side_out / rally integration into computeMatchAnalytics & computePlayerSkillProfiles
    let bo3 = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'side_out',
      targetScore: 5,
      winByTwo: false,
      bestOf: 3,
      initialServingTeam: 'A',
      teamAPlayers: ['pA', null],
      teamBPlayers: ['pB', null],
    });
    for (let i = 0; i < 5; i++) {
      bo3 = recordRally(bo3, 'A', 'm_slg_bo3');
      if (i < 2) bo3 = tagRallyOutcome(bo3, bo3.rallies[bo3.rallies.length - 1].seq, 'ace');
    }
    bo3 = startNextBo3Game(bo3, ['pA', null], ['pB', null]);
    bo3 = recordRally(bo3, 'B', 'm_slg_bo3'); // lost by A

    const bo3Match: Match = {
      id: 'm_slg_bo3',
      session_id: null,
      round_number: null,
      court_number: null,
      game_type: 'singles',
      scoring_mode: 'side_out',
      target_score: 5,
      win_by_two: false,
      status: 'in_progress',
      team_a_name: 'pA',
      team_b_name: 'pB',
      team_a_score: 1,
      team_b_score: 0,
      winner_team: null,
      started_at: new Date().toISOString(),
      completed_at: null,
      duration_seconds: 120,
      participants: [
        { match_id: 'm_slg_bo3', player_id: 'pA', team: 'A', starting_side: 'right' },
        { match_id: 'm_slg_bo3', player_id: 'pB', team: 'B', starting_side: 'right' },
      ],
      rallies: bo3.rallies,
      live_state: bo3,
    };

    const matchAnalytics = computeMatchAnalytics(bo3Match);
    expect(matchAnalytics.teamA.directFinishCount).toBe(2);
    expect(matchAnalytics.teamA.standardWinCount).toBe(3);
    expect(matchAnalytics.teamA.totalBases).toBe(7);
    expect(matchAnalytics.teamA.sluggingSampleSize).toBe(6);
    expect(matchAnalytics.teamA.sluggingPct).toBe(116.7);

    const profiles = computePlayerSkillProfiles([{ id: 'pA' }, { id: 'pB' }], [bo3Match]);
    expect(profiles.get('pA')!.sluggingPct).toBe(116.7);
    expect(profiles.get('pB')!.sluggingPct).toBe(16.7);
  });
});

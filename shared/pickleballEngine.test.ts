import { describe, expect, it } from 'vitest';
import {
  computeEndsSwitched,
  computeMatchAnalytics,
  computeMomentum,
  computePlayerAttributes,
  computePlayerSituationalSplits,
  computePlayerSkillProfiles,
  computeSessionHighlights,
  createInitialLiveState,
  finishActiveInterruption,
  formatScoreCallout,
  getActiveServerPlayerId,
  getActiveServerSide,
  getEffectiveTargetScore,
  getMaxTimeoutsPerTeam,
  isGamePoint,
  isUpsetMatch,
  reconcileMatchRallies,
  recordRally,
  redoLastRally,
  startMatchInterruption,
  startNextBo3Game,
  swapTeamBoxesManually,
  tagRallyOutcome,
  undoActiveInterruption,
  undoLastRally,
} from './pickleballEngine';
import type { Match, Player, Session } from './types';

describe('pickleballEngine', () => {
  it('starts doubles side-out at 0-0-2 with right-side player serving', () => {
    const state = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    expect(formatScoreCallout(state)).toBe('0 - 0 - 2');
    expect(getActiveServerSide(state)).toBe('right');
    expect(getActiveServerPlayerId(state)).toBe('A1');
  });

  it('scores a point, swaps boxes, and transitions from 0-0-2 directly to side-out on fault', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // Team A scores -> 1-0-2, A1 & A2 swap boxes, A1 now serves from left
    s = recordRally(s, 'A', 'm1');
    expect(formatScoreCallout(s)).toBe('1 - 0 - 2');
    expect(s.positions.teamA).toEqual({ right: 'A2', left: 'A1' });
    expect(getActiveServerSide(s)).toBe('left');
    expect(getActiveServerPlayerId(s)).toBe('A1');

    // Team B wins rally -> side-out (because opening server was server 2) -> 0-1-1, B1 serves from right
    s = recordRally(s, 'B', 'm1');
    expect(s.servingTeam).toBe('B');
    expect(s.serverNumber).toBe(1);
    expect(formatScoreCallout(s)).toBe('0 - 1 - 1');
    expect(getActiveServerSide(s)).toBe('right');
    expect(getActiveServerPlayerId(s)).toBe('B1');

    // Team B loses rally on Server 1 -> Server 2 (B2 serves from left)
    s = recordRally(s, 'A', 'm1');
    expect(s.servingTeam).toBe('B');
    expect(s.serverNumber).toBe(2);
    expect(formatScoreCallout(s)).toBe('0 - 1 - 2');
    expect(getActiveServerSide(s)).toBe('left');
    expect(getActiveServerPlayerId(s)).toBe('B2');
  });

  it('enforces win-by-2 at deuce (10-10 -> 11-10 not over -> 12-10 over)', () => {
    let s = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'rally',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', null],
      teamBPlayers: ['B1', null],
    });

    for (let i = 0; i < 10; i++) {
      s = recordRally(s, 'A', 'm2');
      s = recordRally(s, 'B', 'm2');
    }
    expect(s.teamAScore).toBe(10);
    expect(s.teamBScore).toBe(10);
    expect(s.winnerTeam).toBeNull();

    s = recordRally(s, 'A', 'm2');
    expect(s.teamAScore).toBe(11);
    expect(s.winnerTeam).toBeNull();
    expect(isGamePoint(s)).toBe('A');

    s = recordRally(s, 'A', 'm2');
    expect(s.teamAScore).toBe(12);
    expect(s.winnerTeam).toBe('A');
  });

  it('supports deterministic undo and redo with momentum calculation', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    s = recordRally(s, 'A', 'm3');
    s = recordRally(s, 'A', 'm3');
    expect(s.teamAScore).toBe(2);
    expect(computeMomentum(s.rallies).streakCount).toBe(2);

    s = undoLastRally(s, 'A', ['A1', 'A2'], ['B1', 'B2']);
    expect(s.teamAScore).toBe(1);
    expect(s.positions.teamA).toEqual({ right: 'A2', left: 'A1' });

    s = redoLastRally(s);
    expect(s.teamAScore).toBe(2);
    expect(s.positions.teamA).toEqual({ right: 'A1', left: 'A2' });
  });

  it('computes match analytics (side-outs, streaks, comebacks, game points, splits)', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // B breaks A on opening serve (0-0-2 -> side-out)
    s = recordRally(s, 'B', 'm4');
    // B scores 2 points on Server 1
    s = recordRally(s, 'B', 'm4');
    s = recordRally(s, 'B', 'm4');
    // A wins 2 rallies to side out B (Server 1 -> Server 2 -> Side-out)
    s = recordRally(s, 'A', 'm4');
    s = recordRally(s, 'A', 'm4');
    // A goes on an 11-point run to win 11-2
    for (let i = 0; i < 11; i++) {
      s = recordRally(s, 'A', 'm4');
    }

    const analytics = computeMatchAnalytics({
      rallies: s.rallies,
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      winner_team: 'A',
      duration_seconds: 320,
    });

    expect(analytics.totalRallies).toBe(16);
    expect(analytics.teamA.ralliesWon).toBe(13);
    expect(analytics.teamB.ralliesWon).toBe(3);
    expect(analytics.teamA.longestPointRun).toBe(11);
    expect(analytics.teamB.longestPointRun).toBe(2);
    expect(analytics.teamA.sideOuts).toBe(1);
    expect(analytics.teamB.oneAndDoneSideOuts).toBe(1);
    expect(analytics.biggestComeback).toEqual({ team: 'A', deficit: 2 });
    expect(analytics.preSwitch).not.toBeNull();
    expect(analytics.postSwitch).not.toBeNull();
    expect(analytics.avgRallySeconds).toBe(20);
  });

  it('computes player skill profiles and supports rally outcome tagging', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // A1 serves from right to B1, A wins -> tagged as ace
    s = recordRally(s, 'A', 'm5');
    s = tagRallyOutcome(s, 1, 'ace');
    // A1 serves from left to B2, B wins -> side-out, tagged as net
    s = recordRally(s, 'B', 'm5');
    s = tagRallyOutcome(s, 2, 'net');

    const profiles = computePlayerSkillProfiles(
      [{ id: 'A1' }, { id: 'A2' }, { id: 'B1' }, { id: 'B2' }],
      [
        {
          id: 'm5',
          session_id: null,
          round_number: null,
          court_number: null,
          game_type: 'doubles',
          scoring_mode: 'side_out',
          target_score: 11,
          win_by_two: true,
          status: 'in_progress',
          team_a_name: 'A',
          team_b_name: 'B',
          team_a_score: s.teamAScore,
          team_b_score: s.teamBScore,
          winner_team: null,
          started_at: new Date().toISOString(),
          completed_at: null,
          duration_seconds: 30,
          live_state: s,
          participants: [
            { match_id: 'm5', player_id: 'A1', team: 'A', starting_side: 'right' },
            { match_id: 'm5', player_id: 'A2', team: 'A', starting_side: 'left' },
            { match_id: 'm5', player_id: 'B1', team: 'B', starting_side: 'right' },
            { match_id: 'm5', player_id: 'B2', team: 'B', starting_side: 'left' },
          ],
          rallies: s.rallies,
        },
      ]
    );

    const a1 = profiles.get('A1')!;
    const b1 = profiles.get('B1')!;
    const b2 = profiles.get('B2')!;

    expect(a1.servesTotal).toBe(2);
    expect(a1.serveWins).toBe(1);
    expect(a1.serveWinPct).toBe(50);
    expect(a1.tagCounts.ace).toBe(1);
    expect(a1.tagCounts.net).toBe(1);
    expect(b1.receiveRallies).toBe(1);
    expect(b1.receiveWins).toBe(0);
    expect(b2.receiveRallies).toBe(1);
    expect(b2.receiveWins).toBe(1);

    // Below 100-rally & 5-match threshold -> attributes stay locked
    const lockedAttrs = computePlayerAttributes(a1, 2);
    expect(lockedAttrs.unlocked).toBe(false);
    expect(lockedAttrs.ralliesNeeded).toBe(98);
    expect(lockedAttrs.matchesNeeded).toBe(3);
    expect(lockedAttrs.badges).toEqual([]);

    // 100+ rallies but < 5 matches (rating still NR) -> still locked
    const ratingLockedAttrs = computePlayerAttributes(
      { ...a1, ralliesPlayed: 110, servesTotal: 55, serveWins: 38, serveWinPct: 69 },
      4
    );
    expect(ratingLockedAttrs.unlocked).toBe(false);
    expect(ratingLockedAttrs.matchesNeeded).toBe(1);

    // Above 100-rally and 5-match threshold -> unlocks badges
    const unlockedAttrs = computePlayerAttributes(
      {
        ...a1,
        ralliesPlayed: 110,
        servesTotal: 55,
        serveWins: 38,
        serveWinPct: 69,
        receiveRallies: 55,
        receiveWins: 35,
        receiveWinPct: 64,
        clutchRallies: 20,
        clutchWins: 14,
        clutchWinPct: 70,
      },
      5
    );
    expect(unlockedAttrs.unlocked).toBe(true);
    expect(unlockedAttrs.badges.map((b) => b.id)).toEqual([
      'serve_specialist',
      'return_wall',
      'clutch',
    ]);
  });

  it('tracks deuce, game points saved, lead changes, ties, and clutch rallies in rally scoring', () => {
    let s = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'rally',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', null],
      teamBPlayers: ['B1', null],
    });

    // Alternate to 10-10 (ties at 1-1 .. 10-10 = 10 ties; A leads then ties each time)
    for (let i = 0; i < 10; i++) {
      s = recordRally(s, 'A', 'm_deuce');
      s = recordRally(s, 'B', 'm_deuce');
    }
    // B takes first lead 11-10 (game point for B) -> leadChange 1 (A -> B)
    s = recordRally(s, 'B', 'm_deuce');
    // A saves game point -> 11-11 (tie #11)
    s = recordRally(s, 'A', 'm_deuce');
    // B takes 12-11 (game point #2 for B)
    s = recordRally(s, 'B', 'm_deuce');
    // A saves game point #2 -> 12-12 (tie #12)
    s = recordRally(s, 'A', 'm_deuce');
    // A scores 13-12 (leadChange 2: B -> A) and 14-12 (win)
    s = recordRally(s, 'A', 'm_deuce');
    s = recordRally(s, 'A', 'm_deuce');

    expect(s.winnerTeam).toBe('A');
    const analytics = computeMatchAnalytics({
      rallies: s.rallies,
      scoring_mode: 'rally',
      target_score: 11,
      win_by_two: true,
      winner_team: 'A',
      duration_seconds: 260,
    });

    expect(analytics.totalRallies).toBe(26);
    expect(analytics.ties).toBe(12);
    expect(analytics.leadChanges).toBe(2);
    expect(analytics.teamA.gamePointsFaced).toBe(2);
    expect(analytics.teamA.gamePointsSaved).toBe(2);
    expect(analytics.teamB.gamePointsFaced).toBe(2);
    expect(analytics.teamB.gamePointsSaved).toBe(1);
    expect(analytics.clutchRallies).toBe(11); // 8-7 + from 8-8 onwards (8-8, 9-8, 9-9, 10-9, 10-10, 11-10, 11-11, 12-11, 12-12, 13-12)
    expect(analytics.clutchWinsA).toBe(6);
    expect(analytics.clutchWinsB).toBe(5);
    expect(analytics.biggestComeback).toEqual({ team: 'A', deficit: 1 });
  });

  it('excludes blowouts from clutch except game-point, tracks clutchDelta & GP saves/conversions, and applies delta badge rule', () => {
    let s = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'rally',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', null],
      teamBPlayers: ['B1', null],
    });
    // Blowout: A scores 11 straight (8-0, 9-0 are NOT close; only 10-0 is game point!)
    for (let i = 0; i < 11; i++) {
      s = recordRally(s, 'A', 'm_blowout');
    }
    const blowoutMatch: Match = {
      id: 'm_blowout',
      session_id: null,
      round_number: null,
      court_number: null,
      game_type: 'singles',
      scoring_mode: 'rally',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: 'A1',
      team_b_name: 'B1',
      team_a_score: 11,
      team_b_score: 0,
      winner_team: 'A',
      started_at: new Date().toISOString(),
      completed_at: new Date().toISOString(),
      duration_seconds: 120,
      participants: [
        { match_id: 'm_blowout', player_id: 'A1', team: 'A', starting_side: 'right' },
        { match_id: 'm_blowout', player_id: 'B1', team: 'B', starting_side: 'right' },
      ],
      rallies: s.rallies,
      live_state: s,
    };

    const profiles = computePlayerSkillProfiles([{ id: 'A1' }, { id: 'B1' }], [blowoutMatch]);
    const aProf = profiles.get('A1')!;
    const bProf = profiles.get('B1')!;
    // Only 10-0 game point counts as clutch in an 11-0 blowout
    expect(aProf.clutchRallies).toBe(1);
    expect(aProf.gamePointsOwned).toBe(1);
    expect(aProf.gamePointsConverted).toBe(1);
    expect(bProf.gamePointsFaced).toBe(1);
    expect(bProf.gamePointsSaved).toBe(0);

    // Badge rule: 56% clutch with +6% delta unlocks Clutch; 60% clutch with -10% delta does not
    const elevated = computePlayerAttributes(
      { ...aProf, ralliesPlayed: 110, clutchRallies: 20, clutchWins: 11, clutchWinPct: 56, clutchDelta: 6 },
      5
    );
    expect(elevated.badges.map((b) => b.id)).toContain('clutch');

    const dipped = computePlayerAttributes(
      { ...aProf, ralliesPlayed: 110, clutchRallies: 20, clutchWins: 12, clutchWinPct: 60, clutchDelta: -10 },
      5
    );
    expect(dipped.badges.map((b) => b.id)).not.toContain('clutch');
  });

  it('computes server 1 vs 2, outcome tag attribution, side preference, and miss tendency', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // A1 serves 0-0-2 -> ace (1-0-2), then faults (service_fault -> side-out to B 0-1-1)
    s = recordRally(s, 'A', 'm_tags');
    s = tagRallyOutcome(s, 1, 'ace');
    s = recordRally(s, 'B', 'm_tags');
    s = tagRallyOutcome(s, 2, 'service_fault');

    // B1 (Server 1) scores 2 points (winner, winner), then loses on Server 1 -> server_change (net)
    s = recordRally(s, 'B', 'm_tags');
    s = tagRallyOutcome(s, 3, 'winner');
    s = recordRally(s, 'B', 'm_tags');
    s = tagRallyOutcome(s, 4, 'winner');
    s = recordRally(s, 'A', 'm_tags');
    s = tagRallyOutcome(s, 5, 'net');

    // B2 (Server 2) scores 1 point (winner), then loses -> side-out to A (out)
    s = recordRally(s, 'B', 'm_tags');
    s = tagRallyOutcome(s, 6, 'winner');
    s = recordRally(s, 'A', 'm_tags');
    s = tagRallyOutcome(s, 7, 'out');

    const analytics = computeMatchAnalytics({
      rallies: s.rallies,
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      winner_team: null,
      duration_seconds: 140,
    });

    expect(analytics.teamB.server1Serves).toBe(3);
    expect(analytics.teamB.server1Wins).toBe(2);
    expect(analytics.teamB.server2Serves).toBe(2);
    expect(analytics.teamB.server2Wins).toBe(1);

    const profiles = computePlayerSkillProfiles(
      [{ id: 'A1' }, { id: 'A2' }, { id: 'B1' }, { id: 'B2' }],
      [
        {
          id: 'm_tags',
          session_id: null,
          round_number: null,
          court_number: null,
          game_type: 'doubles',
          scoring_mode: 'side_out',
          target_score: 11,
          win_by_two: true,
          status: 'in_progress',
          team_a_name: 'A',
          team_b_name: 'B',
          team_a_score: s.teamAScore,
          team_b_score: s.teamBScore,
          winner_team: null,
          started_at: new Date().toISOString(),
          completed_at: null,
          duration_seconds: 140,
          live_state: s,
          participants: [
            { match_id: 'm_tags', player_id: 'A1', team: 'A', starting_side: 'right' },
            { match_id: 'm_tags', player_id: 'A2', team: 'A', starting_side: 'left' },
            { match_id: 'm_tags', player_id: 'B1', team: 'B', starting_side: 'right' },
            { match_id: 'm_tags', player_id: 'B2', team: 'B', starting_side: 'left' },
          ],
          rallies: s.rallies,
        },
      ]
    );

    // Service fault credited only to A1, not A2
    expect(profiles.get('A1')!.tagCounts.service_fault).toBe(1);
    expect(profiles.get('A2')!.tagCounts.service_fault).toBeUndefined();
    // Net & Out credited to losing team B
    expect(profiles.get('B1')!.tagCounts.net).toBe(1);
    expect(profiles.get('B1')!.tagCounts.out).toBe(1);

    // Attribute side preference + finisher + steady + missTendency (at 100+ rallies & 5+ games)
    const sideAttr = computePlayerAttributes(
      {
        playerId: 'A1',
        ralliesPlayed: 105,
        ralliesWon: 65,
        rallyWinPct: 62,
        servesTotal: 50,
        serveWins: 28,
        serveWinPct: 56,
        serviceTurns: 12,
        ptsPerServiceTurn: 2.33,
        receiveRallies: 55,
        receiveWins: 28,
        receiveWinPct: 51,
        rightSideRallies: 30,
        rightSideWins: 24,
        rightSideWinPct: 80,
        leftSideRallies: 30,
        leftSideWins: 14,
        leftSideWinPct: 47,
        clutchRallies: 18,
        clutchWins: 9,
        clutchWinPct: 50,
        clutchDelta: null,
        gamePointsFaced: 0,
        gamePointsSaved: 0,
        gamePointsOwned: 0,
        gamePointsConverted: 0,
        tagCounts: { ace: 6, winner: 14, net: 15, out: 4, service_fault: 2 },
        sluggingPct: 81.0,
        directFinishCount: 20,
        standardWinCount: 45,
        totalBases: 85,
        sluggingSampleSize: 105,
      },
      5
    );
    expect(sideAttr.unlocked).toBe(true);
    expect(sideAttr.badges.map((b) => b.id)).toContain('right_anchor');
    expect(sideAttr.badges.map((b) => b.id)).toContain('finisher');
    expect(sideAttr.missTendency).toBe('net');
  });

  it('computes situational splits, partner synergy, upsets, and session highlights', () => {
    const mkPlayer = (id: string, name: string, rating: number): Player => ({
      id,
      name,
      nickname: null,
      skill_rating: rating,
      avatar_color: '#1D4ED8',
      created_at: '2026-11-26T00:00:00Z',
    });
    const players: Player[] = [
      mkPlayer('p1', 'Underdog1', 2.8),
      mkPlayer('p2', 'Underdog2', 2.9),
      mkPlayer('p3', 'Fav1', 4.2),
      mkPlayer('p4', 'Fav2', 4.3),
    ];

    const sessions: Session[] = [
      {
        id: 's_in',
        title: 'Indoor Night',
        location: '真備総合公園 (屋内)',
        format: 'rotating_partners',
        courts_count: 1,
        scoring_mode: 'side_out',
        target_score: 11,
        win_by_two: true,
        status: 'completed',
        current_round: 4,
        started_at: '2026-11-26T18:00:00Z',
        ended_at: '2026-11-26T20:00:00Z',
        players: [],
      },
      {
        id: 's_out',
        title: 'Outdoor Morning',
        location: '二日市公園テニス (屋外)',
        format: 'rotating_partners',
        courts_count: 1,
        scoring_mode: 'rally',
        target_score: 11,
        win_by_two: true,
        status: 'completed',
        current_round: 2,
        started_at: '2026-11-27T09:00:00Z',
        ended_at: '2026-11-27T11:00:00Z',
        players: [],
      },
    ];

    const mkMatch = (
      id: string,
      sessionId: string,
      round: number,
      mode: 'side_out' | 'rally',
      winner: 'A' | 'B',
      scoreA: number,
      scoreB: number,
      rallies: Match['rallies'] = []
    ): Match => ({
      id,
      session_id: sessionId,
      round_number: round,
      court_number: 1,
      game_type: 'doubles',
      scoring_mode: mode,
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: 'Underdog1 & Underdog2',
      team_b_name: 'Fav1 & Fav2',
      team_a_score: scoreA,
      team_b_score: scoreB,
      winner_team: winner,
      started_at: '2026-11-26T18:00:00Z',
      completed_at: '2026-11-26T18:15:00Z',
      duration_seconds: 900,
      live_state: null,
      participants: [
        { match_id: id, player_id: 'p1', team: 'A', starting_side: 'right' },
        { match_id: id, player_id: 'p2', team: 'A', starting_side: 'left' },
        { match_id: id, player_id: 'p3', team: 'B', starting_side: 'right' },
        { match_id: id, player_id: 'p4', team: 'B', starting_side: 'left' },
      ],
      rallies,
    });

    // Build 5 outdoor tagged rallies (3 out/service_fault = 60% outdoor error share)
    let outdoorState = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'rally',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['p1', 'p2'],
      teamBPlayers: ['p3', 'p4'],
    });
    for (let i = 1; i <= 5; i++) {
      outdoorState = recordRally(outdoorState, 'A', 'm_o1');
      outdoorState = tagRallyOutcome(outdoorState, i, i <= 3 ? 'out' : 'winner');
    }

    const matches: Match[] = [
      mkMatch('m_i1', 's_in', 1, 'side_out', 'A', 11, 9),
      mkMatch('m_i2', 's_in', 2, 'side_out', 'A', 11, 7),
      mkMatch('m_i3', 's_in', 4, 'side_out', 'B', 8, 11),
      mkMatch('m_o1', 's_out', 1, 'rally', 'A', 11, 9, outdoorState.rallies),
      mkMatch('m_o2', 's_out', 2, 'rally', 'B', 6, 11),
    ];

    const splits = computePlayerSituationalSplits(players, matches, sessions);
    const p1 = splits.get('p1')!;
    expect(p1.indoor).toEqual({ wins: 2, losses: 1, winPct: 67 });
    expect(p1.outdoor).toEqual({ wins: 1, losses: 1, winPct: 50 });
    expect(p1.earlyRounds).toEqual({ wins: 3, losses: 1, winPct: 75 });
    expect(p1.lateRounds).toEqual({ wins: 0, losses: 1, winPct: 0 });
    expect(p1.sideOut).toEqual({ wins: 2, losses: 1, winPct: 67 });
    expect(p1.rallyMode).toEqual({ wins: 1, losses: 1, winPct: 50 });
    expect(p1.underdog).toEqual({ wins: 3, losses: 2, winPct: 60 });
    expect(p1.isGiantKiller).toBe(true);

    const ratingMap = new Map<string, { rating: number | null }>([
      ['p1', { rating: 2.8 }],
      ['p2', { rating: 2.9 }],
      ['p3', { rating: 4.2 }],
      ['p4', { rating: 4.3 }],
    ]);
    expect(isUpsetMatch(matches[0], ratingMap)).toBe(true);
    expect(isUpsetMatch(matches[2], ratingMap)).toBe(false);

    const highlights = computeSessionHighlights(
      sessions[1],
      matches.filter((m) => m.session_id === 's_out'),
      players
    );
    expect(highlights.isOutdoor).toBe(true);
    expect(highlights.outdoorErrorSharePct).toBe(60);
    expect(highlights.bestPair).not.toBeNull();
    expect(highlights.closestMatch?.matchId).toBe('m_o1');
  });

  it('computes positive and negative partner synergy and preserves tags across undo/redo', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });
    s = recordRally(s, 'A', 'm_undo');
    expect(s.version).toBe(1);
    s = tagRallyOutcome(s, 1, 'ace');
    expect(s.rallies[0].outcome_tag).toBe('ace');
    expect(s.version).toBe(2);

    s = undoLastRally(s, 'A', ['A1', 'A2'], ['B1', 'B2']);
    expect(s.rallies).toHaveLength(0);
    expect(s.version).toBe(3);
    s = redoLastRally(s);
    expect(s.rallies).toHaveLength(1);
    expect(s.rallies[0].outcome_tag).toBe('ace');
    expect(s.version).toBe(4);

    const mkP = (id: string): Player => ({
      id,
      name: id,
      nickname: null,
      skill_rating: 3.0,
      avatar_color: '#1D4ED8',
      created_at: '2026-11-26T00:00:00Z',
    });
    const players = [mkP('p1'), mkP('p2'), mkP('p3'), mkP('p4')];
    const mkM = (id: string, a1: string, a2: string, b1: string, b2: string, winner: 'A' | 'B'): Match => ({
      id,
      session_id: null,
      round_number: null,
      court_number: null,
      game_type: 'doubles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: 'A',
      team_b_name: 'B',
      team_a_score: winner === 'A' ? 11 : 5,
      team_b_score: winner === 'B' ? 11 : 5,
      winner_team: winner,
      started_at: '2026-11-26T18:00:00Z',
      completed_at: '2026-11-26T18:15:00Z',
      duration_seconds: 600,
      live_state: null,
      participants: [
        { match_id: id, player_id: a1, team: 'A', starting_side: 'right' },
        { match_id: id, player_id: a2, team: 'A', starting_side: 'left' },
        { match_id: id, player_id: b1, team: 'B', starting_side: 'right' },
        { match_id: id, player_id: b2, team: 'B', starting_side: 'left' },
      ],
      rallies: [],
    });

    // p1+p2 win 2-0 together (100%), while p1+p3 lose 0-2 together (0%)
    const matches: Match[] = [
      mkM('1', 'p1', 'p2', 'p3', 'p4', 'A'),
      mkM('2', 'p1', 'p2', 'p3', 'p4', 'A'),
      mkM('3', 'p1', 'p3', 'p2', 'p4', 'B'),
      mkM('4', 'p1', 'p3', 'p2', 'p4', 'B'),
    ];
    const splits = computePlayerSituationalSplits(players, matches, []);
    // p1=50%, p2=100% -> expected=75%, actual with p2=100% -> +25% synergy
    expect(splits.get('p1')!.partnerSynergy.get('p2')).toBe(25);
    // p1=50%, p3=0% -> expected=25%, actual with p3=0% -> -25% synergy
    expect(splits.get('p1')!.partnerSynergy.get('p3')).toBe(-25);
  });

  it('attributes 2v2 outcome tags exclusively to the selected last-touch player when provided', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // Team A wins rally 1 via B2 hitting Out; Team A wins rally 2 via A2 Winner
    s = recordRally(s, 'A', 'm_last_touch');
    s = tagRallyOutcome(s, 1, 'out', 'B2');
    s = recordRally(s, 'A', 'm_last_touch');
    s = tagRallyOutcome(s, 2, 'winner', 'A2');

    const match: Match = {
      id: 'm_last_touch',
      session_id: null,
      round_number: null,
      court_number: null,
      game_type: 'doubles',
      scoring_mode: 'side_out',
      target_score: 11,
      win_by_two: true,
      status: 'completed',
      team_a_name: 'A1 & A2',
      team_b_name: 'B1 & B2',
      team_a_score: 2,
      team_b_score: 0,
      winner_team: 'A',
      started_at: '2026-11-28T00:00:00Z',
      completed_at: '2026-11-28T00:05:00Z',
      duration_seconds: 300,
      participants: [
        { match_id: 'm_last_touch', player_id: 'A1', team: 'A', starting_side: 'right' },
        { match_id: 'm_last_touch', player_id: 'A2', team: 'A', starting_side: 'left' },
        { match_id: 'm_last_touch', player_id: 'B1', team: 'B', starting_side: 'right' },
        { match_id: 'm_last_touch', player_id: 'B2', team: 'B', starting_side: 'left' },
      ],
      rallies: s.rallies,
      live_state: s,
    };

    const profiles = computePlayerSkillProfiles(
      [{ id: 'A1' }, { id: 'A2' }, { id: 'B1' }, { id: 'B2' }],
      [match]
    );

    expect(profiles.get('B2')!.tagCounts.out).toBe(1);
    expect(profiles.get('B1')!.tagCounts.out).toBeUndefined();
    expect(profiles.get('A2')!.tagCounts.winner).toBe(1);
    expect(profiles.get('A1')!.tagCounts.winner).toBeUndefined();
  });

  it('snapshots 4-box court positions per rally and preserves manual box swaps on undo', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // Rally 1 with initial boxes
    s = recordRally(s, 'A', 'm_pos');
    expect(s.rallies[0].positions).toEqual({
      teamA: { right: 'A1', left: 'A2' },
      teamB: { right: 'B1', left: 'B2' },
    });
    // After point on serve, Team A swapped: left=A1, right=A2
    expect(s.positions.teamA).toEqual({ right: 'A2', left: 'A1' });

    // Manual box swap on Team B before Rally 2
    s = swapTeamBoxesManually(s, 'B');
    s = recordRally(s, 'A', 'm_pos');
    expect(s.rallies[1].positions).toEqual({
      teamA: { right: 'A2', left: 'A1' },
      teamB: { right: 'B2', left: 'B1' },
    });

    // Undoing Rally 2 restores Team B's manually swapped boxes from Rally 2's snapshot
    const undone = undoLastRally(s, 'A', ['A1', 'A2'], ['B1', 'B2']);
    expect(undone.positions.teamB).toEqual({ right: 'B2', left: 'B1' });
  });

  it('supports Best of 3 (Bo3) game progression, score reset, and undo across games', () => {
    let s = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 5,
      winByTwo: false,
      bestOf: 3,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });

    // Team A wins Game 1 (5-0)
    for (let i = 0; i < 5; i++) s = recordRally(s, 'A', 'm_bo3');
    expect(s.awaitingNextGame).toBe(true);
    expect(s.winnerTeam).toBeNull();
    expect(s.gamesWonA).toBe(1);
    expect(s.completedGames).toHaveLength(1);

    // Advance to Game 2 (Team B serves first)
    s = startNextBo3Game(s, ['A1', 'A2'], ['B1', 'B2']);
    expect(s.currentGameNumber).toBe(2);
    expect(s.awaitingNextGame).toBe(false);
    expect(s.teamAScore).toBe(0);
    expect(s.teamBScore).toBe(0);
    expect(s.servingTeam).toBe('B');

    // Team B wins Game 2 (5-0)
    for (let i = 0; i < 5; i++) s = recordRally(s, 'B', 'm_bo3');
    expect(s.awaitingNextGame).toBe(true);
    expect(s.gamesWonB).toBe(1);
    expect(s.winnerTeam).toBeNull();

    // Advance to Game 3 (Team A serves first)
    s = startNextBo3Game(s, ['A1', 'A2'], ['B1', 'B2']);
    expect(s.currentGameNumber).toBe(3);
    expect(s.servingTeam).toBe('A');

    // Team A wins Game 3 (5-0) -> Match Over 2-1
    for (let i = 0; i < 5; i++) s = recordRally(s, 'A', 'm_bo3');
    expect(s.winnerTeam).toBe('A');
    expect(s.gamesWonA).toBe(2);
    expect(s.gamesWonB).toBe(1);
    expect(s.completedGames).toHaveLength(3);

    // Undo final rally of Game 3 -> back to 4-0 in Game 3
    const undone = undoLastRally(s, 'A', ['A1', 'A2'], ['B1', 'B2']);
    expect(undone.winnerTeam).toBeNull();
    expect(undone.currentGameNumber).toBe(3);
    expect(undone.teamAScore).toBe(4);
    expect(undone.gamesWonA).toBe(1);
    expect(undone.gamesWonB).toBe(1);
  });

  it('supports optional hard cap at 15 vs uncapped win-by-2 on 11-point games', () => {
    let capped = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'side_out',
      targetScore: 11,
      winByTwo: true,
      pointCap: 15,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', null],
      teamBPlayers: ['B1', null],
    });
    expect(capped.pointCap).toBe(15);

    // Set up 14-14 tie with Team A serving
    capped = {
      ...capped,
      teamAScore: 14,
      teamBScore: 14,
      servingTeam: 'A',
      winnerTeam: null,
    };
    expect(isGamePoint(capped)).toBe('A');
    const cappedWin = recordRally(capped, 'A', 'm_cap');
    expect(cappedWin.teamAScore).toBe(15);
    expect(cappedWin.winnerTeam).toBe('A');

    // Without pointCap, 14-14 -> 15-14 does NOT win; must win by 2
    const uncapped = { ...capped, pointCap: null };
    expect(isGamePoint(uncapped)).toBeNull();
    const at15_14 = recordRally(uncapped, 'A', 'm_uncap');
    expect(at15_14.teamAScore).toBe(15);
    expect(at15_14.winnerTeam).toBeNull();
    expect(isGamePoint(at15_14)).toBe('A');
    const at16_14 = recordRally(at15_14, 'A', 'm_uncap');
    expect(at16_14.winnerTeam).toBe('A');
  });

  it('restores Bo3 progression on redoLastRally and computes endsSwitched & effectiveTargetScore', () => {
    let s = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'side_out',
      targetScore: 5,
      winByTwo: false,
      bestOf: 3,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', null],
      teamBPlayers: ['B1', null],
    });
    for (let i = 0; i < 5; i++) s = recordRally(s, 'A', 'm_redo_bo3');
    expect(s.awaitingNextGame).toBe(true);
    expect(s.gamesWonA).toBe(1);

    const undone = undoLastRally(s, 'A', ['A1', null], ['B1', null]);
    expect(undone.awaitingNextGame).toBe(false);
    expect(undone.gamesWonA).toBe(0);

    const redone = redoLastRally(undone);
    expect(redone.awaitingNextGame).toBe(true);
    expect(redone.gamesWonA).toBe(1);
    expect(redone.completedGames).toHaveLength(1);

    // computeEndsSwitched: Bo3 11pt switches in G2 and halfway at 6 in G3; Bo3 5pt skips G3 halfway
    expect(
      computeEndsSwitched(
        { targetScore: 11, bestOf: 3, currentGameNumber: 2, teamAScore: 0, teamBScore: 0 },
        false
      ).endsSwitched
    ).toBe(true);
    expect(
      computeEndsSwitched(
        { targetScore: 11, bestOf: 3, currentGameNumber: 3, teamAScore: 6, teamBScore: 4 },
        false
      ).endsSwitched
    ).toBe(false);
    expect(
      computeEndsSwitched(
        { targetScore: 5, bestOf: 3, currentGameNumber: 3, teamAScore: 3, teamBScore: 2 },
        false
      ).endsSwitched
    ).toBe(true);
    expect(
      computeEndsSwitched(
        { targetScore: 5, bestOf: 1, currentGameNumber: 1, teamAScore: 4, teamBScore: 2 },
        true,
        true
      ).endsSwitched
    ).toBe(true);

    // getEffectiveTargetScore: reclassifies 5pt single game, preserves Bo3 targetScore
    expect(
      getEffectiveTargetScore({
        status: 'completed',
        target_score: 11,
        team_a_score: 5,
        team_b_score: 2,
        live_state: null,
      })
    ).toBe(5);
    expect(
      getEffectiveTargetScore({
        status: 'completed',
        target_score: 11,
        team_a_score: 2,
        team_b_score: 1,
        live_state: {
          ...s,
          targetScore: 11,
          completedGames: [{ gameNumber: 1, teamAScore: 11, teamBScore: 5, winnerTeam: 'A' }],
        },
      })
    ).toBe(11);
  });

  it('keeps Bo3 positions and server side synchronized across awaitingNextGame undo/redo and doubles rally parity', () => {
    // 1. Bo3 doubles: Game 1 ends 5-0 (Team A swapped 5 times -> A2 right, A1 left)
    let bo3 = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'side_out',
      targetScore: 5,
      winByTwo: false,
      bestOf: 3,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });
    for (let i = 0; i < 5; i++) bo3 = recordRally(bo3, 'A', 'm_bo3_pos');
    expect(bo3.awaitingNextGame).toBe(true);
    expect(bo3.positions.teamA).toEqual({ right: 'A2', left: 'A1' });

    // Start Game 2 (Team B serves 0-0-2 from right) and record 1 rally in Game 2
    bo3 = startNextBo3Game(bo3, ['A1', 'A2'], ['B1', 'B2']);
    expect(getActiveServerSide(bo3)).toBe('right');
    bo3 = recordRally(bo3, 'B', 'm_bo3_pos'); // 0-1-2, B1 swapped to left
    expect(getActiveServerSide(bo3)).toBe('left');
    expect(bo3.positions.teamB).toEqual({ right: 'B2', left: 'B1' });

    // Undo Game 2's first rally -> returns to Game 1 awaitingNextGame with Game 1's ending positions intact
    const backToG1 = undoLastRally(bo3, 'A', ['A1', 'A2'], ['B1', 'B2']);
    expect(backToG1.currentGameNumber).toBe(1);
    expect(backToG1.awaitingNextGame).toBe(true);
    expect(backToG1.positions.teamA).toEqual({ right: 'A2', left: 'A1' });

    // Redo restores Game 2's state and left-side parity
    const redoneG2 = redoLastRally(backToG1);
    expect(redoneG2.currentGameNumber).toBe(2);
    expect(redoneG2.awaitingNextGame).toBe(false);
    expect(redoneG2.positions.teamB).toEqual({ right: 'B2', left: 'B1' });
    expect(getActiveServerSide(redoneG2)).toBe('left');

    // 2. Doubles rally scoring parity + serve hold / return break analytics
    let rallyState = createInitialLiveState({
      gameType: 'doubles',
      scoringMode: 'rally',
      targetScore: 11,
      winByTwo: true,
      initialServingTeam: 'A',
      teamAPlayers: ['A1', 'A2'],
      teamBPlayers: ['B1', 'B2'],
    });
    rallyState = recordRally(rallyState, 'B', 'm_rally_parity'); // 0-1 side_out -> B serves from left (odd)
    expect(rallyState.servingTeam).toBe('B');
    expect(rallyState.serverNumber).toBe(1);
    expect(rallyState.positions.teamB).toEqual({ right: 'B2', left: 'B1' });
    expect(getActiveServerSide(rallyState)).toBe('left');
    expect(getActiveServerPlayerId(rallyState)).toBe('B1');

    rallyState = recordRally(rallyState, 'B', 'm_rally_parity'); // 0-2 point -> B serves from right (even)
    expect(rallyState.positions.teamB).toEqual({ right: 'B1', left: 'B2' });
    expect(getActiveServerSide(rallyState)).toBe('right');
    expect(getActiveServerPlayerId(rallyState)).toBe('B1');

    const analytics = computeMatchAnalytics({
      scoring_mode: 'rally',
      target_score: 11,
      win_by_two: true,
      winner_team: null,
      duration_seconds: 60,
      rallies: rallyState.rallies,
    });
    expect(analytics.teamA.servesTotal).toBe(1);
    expect(analytics.teamA.serveWins).toBe(0);
    expect(analytics.teamB.receiveWinPct).toBe(100);
    expect(analytics.teamB.servesTotal).toBe(1);
    expect(analytics.teamB.serveWinPct).toBe(100);

    // 3. SSOT reconcileMatchRallies prefers live_state.rallies when ahead and merges DB metadata
    const reconciled = reconcileMatchRallies({
      rallies: rallyState.rallies.slice(0, 1).map((r) => ({ ...r, outcome_tag: 'winner' })),
      live_state: rallyState,
    });
    expect(reconciled).toHaveLength(2);
    expect(reconciled[0].outcome_tag).toBe('winner');
  });

  it('persists timeouts, game pauses, undo, and delay tagging in LiveGameState', () => {
    expect(getMaxTimeoutsPerTeam(5)).toBe(1);
    expect(getMaxTimeoutsPerTeam(11)).toBe(2);
    expect(getMaxTimeoutsPerTeam(15)).toBe(2);
    expect(getMaxTimeoutsPerTeam(21)).toBe(3);

    let s = createInitialLiveState({
      gameType: 'singles',
      scoringMode: 'side_out',
      targetScore: 5,
      winByTwo: false,
      bestOf: 3,
      initialServingTeam: 'A',
      teamAPlayers: ['pA', null],
      teamBPlayers: ['pB', null],
    });

    // Accidental timeout for A -> undo refunds allowance and leaves no interruption history
    s = startMatchInterruption(s, {
      type: 'timeout',
      team: 'A',
      totalSec: 60,
      startedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(s.timeoutsUsed).toEqual({ A: 1, B: 0 });
    expect(s.activeInterruption?.team).toBe('A');
    s = undoActiveInterruption(s);
    expect(s.timeoutsUsed).toEqual({ A: 0, B: 0 });
    expect(s.activeInterruption).toBeNull();
    expect(s.interruptions).toHaveLength(0);

    // Real timeout for A -> max 1 on 5-pt game, second call ignored
    s = startMatchInterruption(s, {
      type: 'timeout',
      team: 'A',
      totalSec: 60,
      startedAt: '2026-12-01T10:01:00.000Z',
    });
    s = finishActiveInterruption(s, 'ended', '2026-12-01T10:01:35.000Z');
    expect(s.timeoutsUsed).toEqual({ A: 1, B: 0 });
    expect(s.interruptions).toHaveLength(1);
    expect(s.interruptions![0]).toMatchObject({
      type: 'timeout',
      team: 'A',
      duration_sec: 35,
      ended_reason: 'ended',
    });
    expect(s.pendingDelayNote).toBe('timeout');

    // Second timeout for A in 5-pt game is blocked
    const blocked = startMatchInterruption(s, { type: 'timeout', team: 'A', totalSec: 60 });
    expect(blocked).toBe(s);

    // Next rally consumes pendingDelayNote and clears it
    s = recordRally(s, 'A', 'm_intr');
    expect(s.rallies[0].delay_flag).toBe(true);
    expect(s.rallies[0].cadence_note).toBe('timeout');
    expect(s.pendingDelayNote).toBeNull();

    // Game pause -> finalized on match_finished even if no rally follows
    s = startMatchInterruption(s, {
      type: 'game_paused',
      startedAt: '2026-12-01T10:02:00.000Z',
    });
    s = finishActiveInterruption(s, 'match_finished', '2026-12-01T10:04:00.000Z');
    expect(s.interruptions).toHaveLength(2);
    expect(s.interruptions![1]).toMatchObject({
      type: 'game_paused',
      team: null,
      duration_sec: 120,
      ended_reason: 'match_finished',
    });

    // Undo rally preserves timeoutsUsed & interruptions
    s = undoLastRally(s, 'A', ['pA', null], ['pB', null]);
    expect(s.timeoutsUsed).toEqual({ A: 1, B: 0 });
    expect(s.interruptions).toHaveLength(2);
  });
});

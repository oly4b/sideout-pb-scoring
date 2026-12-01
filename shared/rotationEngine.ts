import type { Match, PlayerStanding, SessionFormat, SessionPlayer } from './types';

export interface ProposedCourtMatch {
  court_number: number;
  teamA: string[];
  teamB: string[];
}

export interface RoundProposal {
  round_number: number;
  matches: ProposedCourtMatch[];
  sitting_out: string[];
}

export interface TournamentTeamStatus {
  key: string;
  seed: number;
  members: string[];
  rrWins: number;
  rrLosses: number;
  rrPointDiff: number;
  rrPointsFor: number;
  deLosses: number;
  eliminated: boolean;
  eliminatedRound?: number | null;
  bracket: 'W' | 'L' | 'E';
}

export interface TournamentStatus {
  phase: 'round_robin' | 'winners_losers' | 'grand_final' | 'grand_final_reset' | 'completed';
  rrRoundsCount: number;
  currentRound: number;
  teams: TournamentTeamStatus[];
  champion: TournamentTeamStatus | null;
}

/** Returns true for 1v1 singles session formats (casual queue or singles tournament). */
export function isSinglesSessionFormat(format: SessionFormat): boolean {
  return format === 'singles' || format === 'singles_tournament';
}

/** Returns true for Round Robin -> Seeded Double Elimination tournament session formats. */
export function isTournamentSessionFormat(format: SessionFormat): boolean {
  return format === 'doubles_tournament' || format === 'singles_tournament';
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

function teamKey(members: string[]): string {
  return [...members].sort().join('|');
}

/**
 * Computes balanced matchups for the next round of a session across the configured courts.
 * - `rotating_partners` / `open_play`: minimizes repeat partners, repeat opponents, and unequal sit-outs (min 4)
 * - `set_partners`: keeps team_slot pairs intact and rotates opposing pairs (min 4)
 * - `king_of_court`: winners move up a court, losers move down, partners split on each court (min 4)
 * - `singles`: 1v1 matchups minimizing repeat opponents and unequal sit-outs (min 3)
 */
export function generateNextRound(params: {
  format: SessionFormat;
  courtsCount: number;
  sessionPlayers: SessionPlayer[];
  previousMatches: Match[];
  nextRoundNumber: number;
}): RoundProposal {
  const activePlayers = params.sessionPlayers.filter((p) => p.active);
  const playerIds = activePlayers.map((p) => p.player_id);
  const isSingles = isSinglesSessionFormat(params.format);
  const minPlayers = isSingles ? 2 : 4;

  if (playerIds.length < minPlayers) {
    return {
      round_number: params.nextRoundNumber,
      matches: [],
      sitting_out: playerIds,
    };
  }

  const playersPerCourt = isSingles ? 2 : 4;
  const maxCourtsByPlayers = Math.floor(playerIds.length / playersPerCourt);
  const numCourts = Math.max(1, Math.min(params.courtsCount, maxCourtsByPlayers));

  // Track historical counts
  const gamesPlayed = new Map<string, number>();
  const lastRoundPlayed = new Map<string, number>();
  const partnerCounts = new Map<string, number>();
  const opponentCounts = new Map<string, number>();

  for (const pid of playerIds) {
    gamesPlayed.set(pid, 0);
    lastRoundPlayed.set(pid, 0);
  }

  for (const m of params.previousMatches) {
    const teamA = m.participants.filter((p) => p.team === 'A').map((p) => p.player_id);
    const teamB = m.participants.filter((p) => p.team === 'B').map((p) => p.player_id);
    const roundNum = m.round_number ?? 1;

    for (const pid of [...teamA, ...teamB]) {
      gamesPlayed.set(pid, (gamesPlayed.get(pid) ?? 0) + 1);
      lastRoundPlayed.set(pid, Math.max(lastRoundPlayed.get(pid) ?? 0, roundNum));
    }
    if (teamA.length === 2) {
      const k = pairKey(teamA[0], teamA[1]);
      partnerCounts.set(k, (partnerCounts.get(k) ?? 0) + 1);
    }
    if (teamB.length === 2) {
      const k = pairKey(teamB[0], teamB[1]);
      partnerCounts.set(k, (partnerCounts.get(k) ?? 0) + 1);
    }
    for (const a of teamA) {
      for (const b of teamB) {
        const k = pairKey(a, b);
        opponentCounts.set(k, (opponentCounts.get(k) ?? 0) + 1);
      }
    }
  }

  // Tournament logic (Round Robin -> Seeded Double Elimination)
  if (isTournamentSessionFormat(params.format)) {
    return generateTournamentRound({
      isSingles,
      activePlayers,
      numCourts,
      previousMatches: params.previousMatches,
      nextRoundNumber: params.nextRoundNumber,
    });
  }

  // King of the Court logic (when previous round exists)
  if (params.format === 'king_of_court' && params.previousMatches.length > 0) {
    const prevRoundNum = Math.max(...params.previousMatches.map((m) => m.round_number ?? 0));
    const prevRoundMatches = params.previousMatches
      .filter((m) => m.round_number === prevRoundNum)
      .sort((a, b) => (a.court_number ?? 99) - (b.court_number ?? 99));

    if (prevRoundMatches.length > 0) {
      return generateKingOfCourtRound(
        prevRoundMatches,
        playerIds,
        numCourts,
        params.nextRoundNumber,
        gamesPlayed,
        partnerCounts
      );
    }
  }

  // Set Partners logic
  if (params.format === 'set_partners') {
    return generateSetPartnersRound(
      activePlayers,
      numCourts,
      params.nextRoundNumber,
      gamesPlayed,
      opponentCounts
    );
  }

  // Rotating Partners / Open Play / Singles logic
  // 1. Prioritize players who sat out last round to prevent consecutive sit-outs, then fewest games
  const sortedForPlay = [...playerIds].sort((a, b) => {
    if (params.nextRoundNumber > 1) {
      const aSatLast = (lastRoundPlayed.get(a) ?? 0) < params.nextRoundNumber - 1 ? 1 : 0;
      const bSatLast = (lastRoundPlayed.get(b) ?? 0) < params.nextRoundNumber - 1 ? 1 : 0;
      if (bSatLast !== aSatLast) return bSatLast - aSatLast;
    }
    const gDiff = (gamesPlayed.get(a) ?? 0) - (gamesPlayed.get(b) ?? 0);
    if (gDiff !== 0) return gDiff;
    const rDiff = (lastRoundPlayed.get(a) ?? 0) - (lastRoundPlayed.get(b) ?? 0);
    if (rDiff !== 0) return rDiff;
    // deterministic rotation offset by round number so order shifts naturally
    const idxA = (playerIds.indexOf(a) + params.nextRoundNumber * 3) % playerIds.length;
    const idxB = (playerIds.indexOf(b) + params.nextRoundNumber * 3) % playerIds.length;
    return idxA - idxB;
  });

  const playing = sortedForPlay.slice(0, numCourts * playersPerCourt);
  const sittingOut = sortedForPlay.slice(numCourts * playersPerCourt);

  // 2. Greedy + local-search grouping to minimize repeat partners (doubles) & repeat opponents
  const matches = isSingles
    ? optimizeSinglesMatchups(playing, numCourts, opponentCounts, params.nextRoundNumber)
    : optimizeDoublesMatchups(
        playing,
        numCourts,
        partnerCounts,
        opponentCounts,
        params.nextRoundNumber
      );

  return {
    round_number: params.nextRoundNumber,
    matches,
    sitting_out: sittingOut,
  };
}

function generateKingOfCourtRound(
  prevRoundMatches: Match[],
  allPlayerIds: string[],
  numCourts: number,
  nextRoundNumber: number,
  gamesPlayed: Map<string, number>,
  partnerCounts: Map<string, number>
): RoundProposal {
  const activeSet = new Set(allPlayerIds);
  const prevPlayingSet = new Set<string>();
  const courtBuckets: string[][] = Array.from({ length: numCourts }, () => []);

  // Place winners one court up (min court 0), losers one court down
  const overflowLosers: string[] = [];

  for (let i = 0; i < prevRoundMatches.length; i++) {
    const m = prevRoundMatches[i];
    const courtIdx = Math.min(numCourts - 1, Math.max(0, (m.court_number ?? i + 1) - 1));
    const teamA = m.participants
      .filter((p) => p.team === 'A' && activeSet.has(p.player_id))
      .map((p) => p.player_id);
    const teamB = m.participants
      .filter((p) => p.team === 'B' && activeSet.has(p.player_id))
      .map((p) => p.player_id);

    for (const p of [...teamA, ...teamB]) prevPlayingSet.add(p);

    const aWon =
      m.winner_team === 'A' ||
      (m.winner_team === null && m.team_a_score >= m.team_b_score);
    const winners = aWon ? teamA : teamB;
    const losers = aWon ? teamB : teamA;

    const winnerTarget = Math.max(0, courtIdx - 1);
    const loserTarget = courtIdx + 1;

    courtBuckets[winnerTarget].push(...winners);
    if (loserTarget < numCourts) {
      courtBuckets[loserTarget].push(...losers);
    } else {
      overflowLosers.push(...losers);
    }
  }

  // Add players who sat out last round into the lowest courts first
  const satOutLastRound = allPlayerIds
    .filter((id) => !prevPlayingSet.has(id))
    .sort((a, b) => (gamesPlayed.get(a) ?? 0) - (gamesPlayed.get(b) ?? 0));

  const pool = [...satOutLastRound, ...overflowLosers];
  // Fill any court that has < 4 players from pool, top to bottom
  for (let c = 0; c < numCourts; c++) {
    while (courtBuckets[c].length < 4 && pool.length > 0) {
      courtBuckets[c].push(pool.shift()!);
    }
  }

  const matches: ProposedCourtMatch[] = [];
  for (let c = 0; c < numCourts; c++) {
    const players = courtBuckets[c].slice(0, 4);
    if (players.length === 4) {
      // Pick the partner split with fewest repeat partnerships (defaulting to [0,2] vs [1,3])
      const candidates: Array<[[string, string], [string, string]]> = [
        [
          [players[0], players[2]],
          [players[1], players[3]],
        ],
        [
          [players[0], players[3]],
          [players[1], players[2]],
        ],
        [
          [players[0], players[1]],
          [players[2], players[3]],
        ],
      ];
      let best = candidates[0];
      let bestCost = Infinity;
      for (const [tA, tB] of candidates) {
        const cost =
          (partnerCounts.get(pairKey(tA[0], tA[1])) ?? 0) +
          (partnerCounts.get(pairKey(tB[0], tB[1])) ?? 0);
        if (cost < bestCost) {
          bestCost = cost;
          best = [tA, tB];
        }
      }
      matches.push({
        court_number: c + 1,
        teamA: best[0],
        teamB: best[1],
      });
    }
  }

  const assigned = new Set(matches.flatMap((m) => [...m.teamA, ...m.teamB]));
  const sittingOut = allPlayerIds.filter((id) => !assigned.has(id));

  return {
    round_number: nextRoundNumber,
    matches,
    sitting_out: sittingOut,
  };
}

function buildFixedPairs(activePlayers: SessionPlayer[]): {
  pairs: Array<[string, string]>;
  unpaired: string[];
} {
  const bySlot = new Map<number, string[]>();
  const unassigned: string[] = [];

  for (const sp of [...activePlayers].sort((a, b) => a.check_in_order - b.check_in_order)) {
    if (sp.team_slot !== null && sp.team_slot !== undefined) {
      const list = bySlot.get(sp.team_slot) ?? [];
      list.push(sp.player_id);
      bySlot.set(sp.team_slot, list);
    } else {
      unassigned.push(sp.player_id);
    }
  }

  const pairs: Array<[string, string]> = [];
  for (const [, list] of bySlot) {
    if (list.length >= 2) {
      pairs.push([list[0], list[1]]);
    } else if (list.length === 1) {
      unassigned.push(list[0]);
    }
  }
  const remainingUnpaired: string[] = [];
  for (let i = 0; i < unassigned.length; i += 2) {
    if (i + 1 < unassigned.length) {
      pairs.push([unassigned[i], unassigned[i + 1]]);
    } else {
      remainingUnpaired.push(unassigned[i]);
    }
  }
  return { pairs, unpaired: remainingUnpaired };
}

function generateSetPartnersRound(
  activePlayers: SessionPlayer[],
  numCourts: number,
  nextRoundNumber: number,
  gamesPlayed: Map<string, number>,
  opponentCounts: Map<string, number>
): RoundProposal {
  const { pairs } = buildFixedPairs(activePlayers);

  // Sort pairs by fewest games played
  const sortedPairs = [...pairs].sort((a, b) => {
    const gA = (gamesPlayed.get(a[0]) ?? 0) + (gamesPlayed.get(a[1]) ?? 0);
    const gB = (gamesPlayed.get(b[0]) ?? 0) + (gamesPlayed.get(b[1]) ?? 0);
    return gA - gB;
  });

  const activePairs = sortedPairs.slice(0, numCourts * 2);
  const matches: ProposedCourtMatch[] = [];
  const used = new Set<number>();

  for (let i = 0; i < activePairs.length; i++) {
    if (used.has(i)) continue;
    let bestJ = -1;
    let bestScore = Infinity;
    for (let j = i + 1; j < activePairs.length; j++) {
      if (used.has(j)) continue;
      let oppCost = 0;
      for (const a of activePairs[i]) {
        for (const b of activePairs[j]) {
          oppCost += opponentCounts.get(pairKey(a, b)) ?? 0;
        }
      }
      if (oppCost < bestScore) {
        bestScore = oppCost;
        bestJ = j;
      }
    }
    if (bestJ !== -1) {
      used.add(i);
      used.add(bestJ);
      matches.push({
        court_number: matches.length + 1,
        teamA: activePairs[i],
        teamB: activePairs[bestJ],
      });
    }
  }

  const assignedIds = new Set(matches.flatMap((m) => [...m.teamA, ...m.teamB]));
  const sittingOut = activePlayers
    .map((p) => p.player_id)
    .filter((id) => !assignedIds.has(id));

  return {
    round_number: nextRoundNumber,
    matches,
    sitting_out: sittingOut,
  };
}

function optimizeDoublesMatchups(
  playing: string[],
  numCourts: number,
  partnerCounts: Map<string, number>,
  opponentCounts: Map<string, number>,
  roundSeed: number
): ProposedCourtMatch[] {
  // Deterministic Fisher-Yates seeded permutations + pick lowest-cost assignment
  const trials = Math.min(250, Math.max(40, playing.length * 15));
  let bestLayout: string[] = [...playing];
  let bestCost = Infinity;

  let seed = roundSeed * 2654435761 + playing.length * 97;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  const evaluate = (arr: string[]): number => {
    let cost = 0;
    for (let c = 0; c < numCourts; c++) {
      const a1 = arr[c * 4];
      const a2 = arr[c * 4 + 1];
      const b1 = arr[c * 4 + 2];
      const b2 = arr[c * 4 + 3];
      // Heavily penalize repeat partners
      const pA = partnerCounts.get(pairKey(a1, a2)) ?? 0;
      const pB = partnerCounts.get(pairKey(b1, b2)) ?? 0;
      cost += (pA * pA + pB * pB) * 20 + (pA + pB) * 10;

      // Moderately penalize repeat opponents
      for (const a of [a1, a2]) {
        for (const b of [b1, b2]) {
          const opp = opponentCounts.get(pairKey(a, b)) ?? 0;
          cost += opp * opp * 2 + opp;
        }
      }
    }
    return cost;
  };

  for (let t = 0; t < trials; t++) {
    const candidate = [...playing];
    if (t > 0) {
      for (let i = candidate.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        [candidate[i], candidate[j]] = [candidate[j], candidate[i]];
      }
    }
    const cost = evaluate(candidate);
    if (cost < bestCost) {
      bestCost = cost;
      bestLayout = candidate;
      if (bestCost === 0) break;
    }
  }

  const matches: ProposedCourtMatch[] = [];
  for (let c = 0; c < numCourts; c++) {
    matches.push({
      court_number: c + 1,
      teamA: [bestLayout[c * 4], bestLayout[c * 4 + 1]],
      teamB: [bestLayout[c * 4 + 2], bestLayout[c * 4 + 3]],
    });
  }
  return matches;
}

function optimizeSinglesMatchups(
  playing: string[],
  numCourts: number,
  opponentCounts: Map<string, number>,
  roundSeed: number
): ProposedCourtMatch[] {
  const trials = Math.min(200, Math.max(30, playing.length * 12));
  let bestLayout: string[] = [...playing];
  let bestCost = Infinity;

  let seed = roundSeed * 2654435761 + playing.length * 131;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  const evaluate = (arr: string[]): number => {
    let cost = 0;
    for (let c = 0; c < numCourts; c++) {
      const a = arr[c * 2];
      const b = arr[c * 2 + 1];
      const opp = opponentCounts.get(pairKey(a, b)) ?? 0;
      cost += opp * opp * 10 + opp * 5;
    }
    return cost;
  };

  for (let t = 0; t < trials; t++) {
    const candidate = [...playing];
    if (t > 0) {
      for (let i = candidate.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        [candidate[i], candidate[j]] = [candidate[j], candidate[i]];
      }
    }
    const cost = evaluate(candidate);
    if (cost < bestCost) {
      bestCost = cost;
      bestLayout = candidate;
      if (bestCost === 0) break;
    }
  }

  const matches: ProposedCourtMatch[] = [];
  for (let c = 0; c < numCourts; c++) {
    matches.push({
      court_number: c + 1,
      teamA: [bestLayout[c * 2]],
      teamB: [bestLayout[c * 2 + 1]],
    });
  }
  return matches;
}

function buildTournamentTeams(
  isSingles: boolean,
  activePlayers: SessionPlayer[]
): { teams: string[][]; unpaired: string[] } {
  const ordered = [...activePlayers].sort((a, b) => a.check_in_order - b.check_in_order);
  if (isSingles) {
    return { teams: ordered.map((p) => [p.player_id]), unpaired: [] };
  }
  const { pairs, unpaired } = buildFixedPairs(ordered);
  return { teams: pairs, unpaired };
}

function computeRoundRobinRoundsCount(teamCount: number): number {
  if (teamCount < 2) return 0;
  return teamCount % 2 === 0 ? teamCount - 1 : teamCount;
}

/** Generates circle-method round-robin pairings for `roundIndex` (1-based). */
function getRoundRobinPairings(teams: string[][], roundIndex: number): Array<[string[], string[]]> {
  const n = teams.length;
  if (n < 2) return [];
  const padded: Array<string[] | null> = n % 2 === 0 ? [...teams] : [...teams, null];
  const m = padded.length;
  const rot = [...padded];
  for (let step = 1; step < roundIndex; step++) {
    const last = rot.pop()!;
    rot.splice(1, 0, last);
  }
  const pairings: Array<[string[], string[]]> = [];
  for (let i = 0; i < m / 2; i++) {
    const a = rot[i];
    const b = rot[m - 1 - i];
    if (a && b) pairings.push([a, b]);
  }
  return pairings;
}

function computeSeededTournamentState(params: {
  isSingles: boolean;
  activePlayers: SessionPlayer[];
  previousMatches: Match[];
  currentRound: number;
}): TournamentStatus {
  const { teams: rawTeams } = buildTournamentTeams(params.isSingles, params.activePlayers);
  const rrRoundsCount = computeRoundRobinRoundsCount(rawTeams.length);
  const byKey = new Map<
    string,
    {
      key: string;
      members: string[];
      initialIdx: number;
      rrWins: number;
      rrLosses: number;
      rrPointsFor: number;
      rrPointsAgainst: number;
      deLosses: number;
      eliminatedRound: number | null;
    }
  >();

  rawTeams.forEach((members, idx) => {
    const key = teamKey(members);
    byKey.set(key, {
      key,
      members,
      initialIdx: idx,
      rrWins: 0,
      rrLosses: 0,
      rrPointsFor: 0,
      rrPointsAgainst: 0,
      deLosses: 0,
      eliminatedRound: null as number | null,
    });
  });

  const completed = params.previousMatches.filter(
    (m) => m.status === 'completed' && m.winner_team !== null
  );

  // Track head-to-head results between pairs of teams for RR tie-breaking;
  // unplayed/forfeited (winner_team === null) and BYE rounds are excluded from wins and point diff.
  const h2h = new Map<string, Map<string, { wins: number; diff: number }>>();
  const recordH2h = (winnerKey: string, loserKey: string, margin: number) => {
    const wMap = h2h.get(winnerKey) ?? new Map<string, { wins: number; diff: number }>();
    const wRec = wMap.get(loserKey) ?? { wins: 0, diff: 0 };
    wRec.wins += 1;
    wRec.diff += margin;
    wMap.set(loserKey, wRec);
    h2h.set(winnerKey, wMap);

    const lMap = h2h.get(loserKey) ?? new Map<string, { wins: number; diff: number }>();
    const lRec = lMap.get(winnerKey) ?? { wins: 0, diff: 0 };
    lRec.diff -= margin;
    lMap.set(winnerKey, lRec);
    h2h.set(loserKey, lMap);
  };

  for (const m of completed) {
    if ((m.round_number ?? 1) > rrRoundsCount) continue;
    const keyA = teamKey(m.participants.filter((p) => p.team === 'A').map((p) => p.player_id));
    const keyB = teamKey(m.participants.filter((p) => p.team === 'B').map((p) => p.player_id));
    const tA = byKey.get(keyA);
    const tB = byKey.get(keyB);
    if (!tA || !tB) continue;

    tA.rrPointsFor += m.team_a_score;
    tA.rrPointsAgainst += m.team_b_score;
    tB.rrPointsFor += m.team_b_score;
    tB.rrPointsAgainst += m.team_a_score;

    const margin = Math.abs(m.team_a_score - m.team_b_score);
    if (m.winner_team === 'A') {
      tA.rrWins += 1;
      tB.rrLosses += 1;
      recordH2h(keyA, keyB, margin);
    } else {
      tB.rrWins += 1;
      tA.rrLosses += 1;
      recordH2h(keyB, keyA, margin);
    }
  }

  const seeded = [...byKey.values()].sort((a, b) => {
    if (b.rrWins !== a.rrWins) return b.rrWins - a.rrWins;
    const h2hA = h2h.get(a.key)?.get(b.key);
    const h2hB = h2h.get(b.key)?.get(a.key);
    if (h2hA && h2hB && h2hB.wins !== h2hA.wins) return h2hB.wins - h2hA.wins;
    if (h2hA && h2hB && h2hB.diff !== h2hA.diff) return h2hB.diff - h2hA.diff;
    const diffA = a.rrPointsFor - a.rrPointsAgainst;
    const diffB = b.rrPointsFor - b.rrPointsAgainst;
    if (diffB !== diffA) return diffB - diffA;
    if (b.rrPointsFor !== a.rrPointsFor) return b.rrPointsFor - a.rrPointsFor;
    return a.initialIdx - b.initialIdx;
  });

  const deCompleted = completed
    .filter((m) => (m.round_number ?? 0) > rrRoundsCount)
    .sort((a, b) => (a.round_number ?? 0) - (b.round_number ?? 0));

  for (const m of deCompleted) {
    const keyA = teamKey(m.participants.filter((p) => p.team === 'A').map((p) => p.player_id));
    const keyB = teamKey(m.participants.filter((p) => p.team === 'B').map((p) => p.player_id));
    const loser = m.winner_team === 'A' ? byKey.get(keyB) : byKey.get(keyA);
    if (loser) {
      loser.deLosses += 1;
      if (loser.deLosses >= 2 && loser.eliminatedRound === null) {
        loser.eliminatedRound = m.round_number ?? rrRoundsCount + 1;
      }
    }
  }

  const teamsStatus: TournamentTeamStatus[] = seeded.map((t, idx) => {
    const eliminated = t.deLosses >= 2;
    const bracket: 'W' | 'L' | 'E' = eliminated ? 'E' : t.deLosses === 0 ? 'W' : 'L';
    return {
      key: t.key,
      seed: idx + 1,
      members: t.members,
      rrWins: t.rrWins,
      rrLosses: t.rrLosses,
      rrPointDiff: t.rrPointsFor - t.rrPointsAgainst,
      rrPointsFor: t.rrPointsFor,
      deLosses: t.deLosses,
      eliminated,
      eliminatedRound: t.eliminatedRound,
      bracket,
    };
  });

  const activeW = teamsStatus.filter((t) => t.bracket === 'W');
  const activeL = teamsStatus.filter((t) => t.bracket === 'L');
  const remaining = activeW.length + activeL.length;

  let phase: TournamentStatus['phase'] = 'round_robin';
  let champion: TournamentTeamStatus | null = null;
  if (params.currentRound > rrRoundsCount || deCompleted.length > 0) {
    if (remaining <= 1 && teamsStatus.length >= 2) {
      phase = 'completed';
      champion = activeW[0] ?? activeL[0] ?? null;
    } else if (activeW.length === 0 && activeL.length === 2) {
      phase = 'grand_final_reset';
    } else if (activeW.length === 1 && activeL.length === 1) {
      phase = 'grand_final';
    } else {
      phase = 'winners_losers';
    }
  }

  return {
    phase,
    rrRoundsCount,
    currentRound: params.currentRound,
    teams: teamsStatus,
    champion,
  };
}

export interface TournamentMatchStageLabel {
  en: string;
  ja: string;
  shortEn: string;
}

/** Computes stage labels (Round Robin, Upper Semis, Upper Final, Lower Bracket, Grand Final, etc.) for a tournament round and its matches. */
export function getTournamentRoundStageLabels(params: {
  format: SessionFormat;
  sessionPlayers: SessionPlayer[];
  matches: Match[];
  roundNumber: number;
}): {
  roundLabel: TournamentMatchStageLabel;
  matchLabels: Map<string, TournamentMatchStageLabel>;
} | null {
  if (!isTournamentSessionFormat(params.format)) return null;
  const isSingles = isSinglesSessionFormat(params.format);
  const activePlayers = params.sessionPlayers.filter((p) => p.active);
  const { teams } = buildTournamentTeams(isSingles, activePlayers);
  const rrRoundsCount = computeRoundRobinRoundsCount(teams.length);
  const matchLabels = new Map<string, TournamentMatchStageLabel>();
  const roundMatches = params.matches.filter((m) => m.round_number === params.roundNumber);

  if (params.roundNumber <= rrRoundsCount) {
    const rrLabel: TournamentMatchStageLabel = {
      en: 'Round Robin',
      ja: '総当り戦',
      shortEn: 'RR',
    };
    for (const m of roundMatches) matchLabels.set(m.id, rrLabel);
    return { roundLabel: rrLabel, matchLabels };
  }

  const priorMatches = params.matches.filter((m) => (m.round_number ?? 0) < params.roundNumber);
  const stateBefore = computeSeededTournamentState({
    isSingles,
    activePlayers,
    previousMatches: priorMatches,
    currentRound: params.roundNumber,
  });

  const byKey = new Map(stateBefore.teams.map((t) => [t.key, t]));
  const activeW = stateBefore.teams.filter((t) => t.bracket === 'W');
  const activeL = stateBefore.teams.filter((t) => t.bracket === 'L');

  let roundLabel: TournamentMatchStageLabel = {
    en: 'Eliminations',
    ja: '敗退戦',
    shortEn: 'Elim',
  };

  if (activeW.length === 0 && activeL.length === 2) {
    roundLabel = { en: 'Grand Final Reset', ja: 'GF再戦', shortEn: 'GF Reset' };
  } else if (activeW.length === 1 && activeL.length === 1) {
    roundLabel = { en: 'Grand Final', ja: 'グランドファイナル', shortEn: 'GF' };
  }

  for (const m of roundMatches) {
    const keyA = teamKey(m.participants.filter((p) => p.team === 'A').map((p) => p.player_id));
    const keyB = teamKey(m.participants.filter((p) => p.team === 'B').map((p) => p.player_id));
    const tA = byKey.get(keyA);
    const tB = byKey.get(keyB);
    const lossesA = tA?.deLosses ?? 0;
    const lossesB = tB?.deLosses ?? 0;

    let label: TournamentMatchStageLabel;
    if (activeW.length === 0 && activeL.length === 2) {
      label = { en: 'Grand Final Reset', ja: 'GF再戦', shortEn: 'GF Reset' };
    } else if (lossesA !== lossesB || (activeW.length === 1 && activeL.length === 1)) {
      label = { en: 'Grand Final', ja: 'グランドファイナル', shortEn: 'GF' };
    } else if (lossesA === 0 && lossesB === 0) {
      if (activeW.length <= 2) {
        label = { en: 'Upper Final', ja: 'アッパー決勝', shortEn: 'U-Final' };
      } else if (activeW.length <= 4) {
        label = { en: 'Upper Semis', ja: 'アッパー準決勝', shortEn: 'U-Semi' };
      } else if (activeW.length <= 8) {
        label = { en: 'Upper Quarters', ja: 'アッパー準々決勝', shortEn: 'U-QF' };
      } else {
        label = { en: 'Upper Bracket', ja: 'アッパー戦', shortEn: 'Upper' };
      }
    } else {
      if (activeL.length <= 2 && activeW.length <= 1) {
        label = { en: 'Lower Final', ja: 'ロワー決勝', shortEn: 'L-Final' };
      } else if (activeL.length <= 4 && activeW.length <= 2) {
        label = { en: 'Lower Semis', ja: 'ロワー準決勝', shortEn: 'L-Semi' };
      } else {
        label = { en: 'Lower Bracket', ja: 'ロワー戦', shortEn: 'Lower' };
      }
    }
    matchLabels.set(m.id, label);
  }

  return { roundLabel, matchLabels };
}

/** Sorts session standings by Double Elimination bracket placement once Round Robin finishes. */
export function sortTournamentStandings(
  standings: PlayerStanding[],
  params: {
    format: SessionFormat;
    sessionPlayers: SessionPlayer[];
    matches: Match[];
    currentRound: number;
  }
): PlayerStanding[] {
  if (!isTournamentSessionFormat(params.format)) return standings;
  const status = getTournamentStatus({
    format: params.format,
    sessionPlayers: params.sessionPlayers,
    previousMatches: params.matches,
    currentRound: params.currentRound,
  });
  if (status.phase === 'round_robin') return standings;

  const bracketPriority = { W: 0, L: 1, E: 2 } as const;
  const orderedTeams = [...status.teams].sort((a, b) => {
    const pDiff = bracketPriority[a.bracket] - bracketPriority[b.bracket];
    if (pDiff !== 0) return pDiff;
    if (a.bracket === 'E' && b.bracket === 'E') {
      const rDiff = (b.eliminatedRound ?? 0) - (a.eliminatedRound ?? 0);
      if (rDiff !== 0) return rDiff;
    }
    return a.seed - b.seed;
  });

  const playerRank = new Map<string, number>();
  orderedTeams.forEach((team, idx) => {
    for (const pid of team.members) {
      playerRank.set(pid, idx);
    }
  });

  return [...standings].sort((a, b) => {
    const rA = playerRank.get(a.player_id) ?? Number.MAX_SAFE_INTEGER;
    const rB = playerRank.get(b.player_id) ?? Number.MAX_SAFE_INTEGER;
    return rA - rB;
  });
}

/** Returns current Round Robin / Double Elimination tournament phase, seedings, and champion if decided. */
export function getTournamentStatus(params: {
  format: SessionFormat;
  sessionPlayers: SessionPlayer[];
  previousMatches: Match[];
  currentRound: number;
}): TournamentStatus {
  const activePlayers = params.sessionPlayers.filter((p) => p.active);
  return computeSeededTournamentState({
    isSingles: isSinglesSessionFormat(params.format),
    activePlayers,
    previousMatches: params.previousMatches,
    currentRound: params.currentRound,
  });
}

function pairBracketTeams(list: TournamentTeamStatus[]): Array<[TournamentTeamStatus, TournamentTeamStatus]> {
  const pairs: Array<[TournamentTeamStatus, TournamentTeamStatus]> = [];
  // If odd count, highest seed gets a bye and remaining pair high-vs-low
  const working = list.length % 2 === 1 ? list.slice(1) : list;
  const half = Math.floor(working.length / 2);
  for (let i = 0; i < half; i++) {
    pairs.push([working[i], working[working.length - 1 - i]]);
  }
  return pairs;
}

function generateTournamentRound(params: {
  isSingles: boolean;
  activePlayers: SessionPlayer[];
  numCourts: number;
  previousMatches: Match[];
  nextRoundNumber: number;
}): RoundProposal {
  const { teams, unpaired } = buildTournamentTeams(params.isSingles, params.activePlayers);
  const rrRoundsCount = computeRoundRobinRoundsCount(teams.length);

  if (teams.length < 2) {
    return {
      round_number: params.nextRoundNumber,
      matches: [],
      sitting_out: params.activePlayers.map((p) => p.player_id),
    };
  }

  let proposedPairings: Array<[string[], string[]]> = [];

  if (params.nextRoundNumber <= rrRoundsCount) {
    proposedPairings = getRoundRobinPairings(teams, params.nextRoundNumber);
  } else {
    const state = computeSeededTournamentState({
      isSingles: params.isSingles,
      activePlayers: params.activePlayers,
      previousMatches: params.previousMatches,
      currentRound: params.nextRoundNumber,
    });

    if (state.phase === 'completed') {
      return {
        round_number: params.nextRoundNumber,
        matches: [],
        sitting_out: params.activePlayers.map((p) => p.player_id),
      };
    }

    const activeW = state.teams.filter((t) => t.bracket === 'W');
    const activeL = state.teams.filter((t) => t.bracket === 'L');
    const deMatchesCount = params.previousMatches.filter(
      (m) => (m.round_number ?? 0) > rrRoundsCount
    ).length;

    if (activeW.length === 0 && activeL.length === 2) {
      proposedPairings = [[activeL[0].members, activeL[1].members]];
    } else if (activeW.length === 1 && activeL.length === 1) {
      proposedPairings = [[activeW[0].members, activeL[0].members]];
    } else {
      // Winners Bracket
      if (activeW.length >= 2) {
        if (deMatchesCount === 0) {
          // First DE round: top (B - N) seeds get byes
          let bracketSize = 2;
          while (bracketSize < activeW.length) bracketSize *= 2;
          const byes = bracketSize - activeW.length;
          const wPairings = pairBracketTeams(activeW.slice(byes));
          proposedPairings.push(...wPairings.map(([a, b]) => [a.members, b.members] as [string[], string[]]));
        } else {
          const wPairings = pairBracketTeams(activeW);
          proposedPairings.push(...wPairings.map(([a, b]) => [a.members, b.members] as [string[], string[]]));
        }
      }
      // Losers Bracket
      if (activeL.length >= 2) {
        const lPairings = pairBracketTeams(activeL);
        proposedPairings.push(...lPairings.map(([a, b]) => [a.members, b.members] as [string[], string[]]));
      }
    }
  }

  const matches: ProposedCourtMatch[] = proposedPairings.map(([teamA, teamB], idx) => ({
    court_number: (idx % Math.max(1, params.numCourts)) + 1,
    teamA,
    teamB,
  }));

  const assignedIds = new Set(matches.flatMap((m) => [...m.teamA, ...m.teamB]));
  const sittingOut = [
    ...params.activePlayers.map((p) => p.player_id).filter((id) => !assignedIds.has(id)),
    ...unpaired.filter((id) => assignedIds.has(id)),
  ];

  return {
    round_number: params.nextRoundNumber,
    matches,
    sitting_out: Array.from(new Set(sittingOut)),
  };
}

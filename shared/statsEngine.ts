import { computeSeparateDuprRatings } from './ratingEngine';
import type {
  GameType,
  Match,
  ObjectiveSluggingStats,
  PairRecord,
  Player,
  PlayerDetailStats,
  PlayerStanding,
  RallyEvent,
  RallyOutcomeTag,
  ScoringMode,
  TargetScore,
  TeamId,
} from './types';

/** Computes overall leaderboard standings (W-L, win %, PF, PA, point diff, streak, and separate doubles/singles ratings). */
export function computeStandings(players: Player[], matches: Match[]): PlayerStanding[] {
  const { doubles, singles } = computeSeparateDuprRatings(players, matches);
  const completed = matches
    .filter((m) => m.status === 'completed' && m.winner_team !== null)
    .sort((a, b) => {
      const tA = new Date(a.completed_at ?? a.started_at).getTime();
      const tB = new Date(b.completed_at ?? b.started_at).getTime();
      return tA - tB;
    });

  const statsMap = new Map<string, PlayerStanding>();
  for (const p of players) {
    const d = doubles.ratings.get(p.id);
    const s = singles.ratings.get(p.id);
    statsMap.set(p.id, {
      player_id: p.id,
      name: p.name,
      avatar_color: p.avatar_color,
      skill_rating: d?.rating ?? s?.rating ?? null,
      rating_delta: d?.lastDelta ?? s?.lastDelta ?? null,
      doubles_rating: d?.rating ?? null,
      doubles_delta: d?.lastDelta ?? null,
      doubles_wins: d?.wins ?? 0,
      doubles_losses: d?.losses ?? 0,
      singles_rating: s?.rating ?? null,
      singles_delta: s?.lastDelta ?? null,
      singles_wins: s?.wins ?? 0,
      singles_losses: s?.losses ?? 0,
      games_played: 0,
      wins: 0,
      losses: 0,
      win_pct: 0,
      points_for: 0,
      points_against: 0,
      point_diff: 0,
      streak: 0,
    });
  }

  for (const m of completed) {
    for (const part of m.participants) {
      const s = statsMap.get(part.player_id);
      if (!s) continue;

      const won = m.winner_team === part.team;
      const pf = part.team === 'A' ? m.team_a_score : m.team_b_score;
      const pa = part.team === 'A' ? m.team_b_score : m.team_a_score;

      s.games_played += 1;
      if (won) {
        s.wins += 1;
        s.streak = s.streak >= 0 ? s.streak + 1 : 1;
      } else {
        s.losses += 1;
        s.streak = s.streak <= 0 ? s.streak - 1 : -1;
      }
      s.points_for += pf;
      s.points_against += pa;
      s.point_diff = s.points_for - s.points_against;
      s.win_pct = s.games_played > 0 ? Math.round((s.wins / s.games_played) * 1000) / 10 : 0;
    }
  }

  return Array.from(statsMap.values()).sort((a, b) => {
    if (b.wins !== a.wins) return b.wins - a.wins;
    if (b.win_pct !== a.win_pct) return b.win_pct - a.win_pct;
    if (b.point_diff !== a.point_diff) return b.point_diff - a.point_diff;
    return b.points_for - a.points_for;
  });
}

/** Computes detailed head-to-head opponent records, doubles partner records, and recent matches for a player. */
export function computePlayerDetailStats(
  playerId: string,
  players: Player[],
  matches: Match[]
): PlayerDetailStats | null {
  const playerMap = new Map(players.map((p) => [p.id, p]));
  const standings = computeStandings(players, matches);
  const base = standings.find((s) => s.player_id === playerId);
  if (!base) return null;

  const teammateMap = new Map<string, PairRecord>();
  const opponentMap = new Map<string, PairRecord>();

  const playerMatches = matches
    .filter((m) => m.participants.some((p) => p.player_id === playerId))
    .sort((a, b) => {
      const tA = new Date(a.completed_at ?? a.started_at).getTime();
      const tB = new Date(b.completed_at ?? b.started_at).getTime();
      return tB - tA;
    });

  for (const m of playerMatches) {
    if (m.status !== 'completed' || !m.winner_team) continue;
    const myPart = m.participants.find((p) => p.player_id === playerId);
    if (!myPart) continue;

    const won = m.winner_team === myPart.team;
    const pf = myPart.team === 'A' ? m.team_a_score : m.team_b_score;
    const pa = myPart.team === 'A' ? m.team_b_score : m.team_a_score;
    const diff = pf - pa;

    for (const other of m.participants) {
      if (other.player_id === playerId) continue;
      const otherPlayer = playerMap.get(other.player_id);
      if (!otherPlayer) continue;

      const targetMap = other.team === myPart.team ? teammateMap : opponentMap;
      const rec = targetMap.get(other.player_id) ?? {
        other_player_id: other.player_id,
        other_name: otherPlayer.name,
        other_color: otherPlayer.avatar_color,
        games: 0,
        wins: 0,
        losses: 0,
        win_pct: 0,
        point_diff: 0,
      };
      rec.games += 1;
      if (won) rec.wins += 1;
      else rec.losses += 1;
      rec.point_diff += diff;
      rec.win_pct = Math.round((rec.wins / rec.games) * 1000) / 10;
      targetMap.set(other.player_id, rec);
    }
  }

  const sortPairs = (a: PairRecord, b: PairRecord) =>
    b.games !== a.games ? b.games - a.games : b.win_pct - a.win_pct;

  return {
    ...base,
    teammates: Array.from(teammateMap.values()).sort(sortPairs),
    opponents: Array.from(opponentMap.values()).sort(sortPairs),
    recent_matches: playerMatches.slice(0, 15),
  };
}

export interface RallyCadenceSummary {
  rawAvgSec: number | null;
  cleanAvgSec: number | null;
  medianCadenceSec: number | null;
  rollingMedianSec: number | null;
  iqrUpperFenceSec: number | null;
  rawCount: number;
  cleanCount: number;
  delayCount: number;
}

function medianOf(sorted: number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Computes raw and outlier-filtered rally cadence metrics, separating ball-retrieval
 * or timeout spikes via explicit `delay_flag`/`cadence_note` or `Q3 + 1.5 * IQR`.
 */
export function computeRallyCadence(
  rallies: RallyEvent[],
  options?: { maxFallbackSec?: number; rollingWindow?: number }
): RallyCadenceSummary {
  const maxFallbackSec = options?.maxFallbackSec ?? 90;
  const rollingWindow = Math.max(1, options?.rollingWindow ?? 5);
  const intervals: Array<{ sec: number; explicitDelay: boolean }> = [];

  for (let i = 0; i < rallies.length; i++) {
    const cur = rallies[i];
    const explicitDelay =
      Boolean(cur.delay_flag) ||
      cur.cadence_note === 'ball_retrieval' ||
      cur.cadence_note === 'timeout' ||
      cur.cadence_note === 'game_paused';

    if (typeof cur.rally_duration_ms === 'number' && cur.rally_duration_ms > 0) {
      intervals.push({ sec: cur.rally_duration_ms / 1000, explicitDelay });
      continue;
    }
    if (i === 0) continue;
    const prevMs = Date.parse(rallies[i - 1].created_at);
    const curMs = Date.parse(cur.created_at);
    if (Number.isFinite(prevMs) && Number.isFinite(curMs)) {
      const sec = (curMs - prevMs) / 1000;
      if (sec >= 0.5 && sec <= 600) {
        intervals.push({ sec, explicitDelay });
      }
    }
  }

  if (intervals.length === 0) {
    return {
      rawAvgSec: null,
      cleanAvgSec: null,
      medianCadenceSec: null,
      rollingMedianSec: null,
      iqrUpperFenceSec: null,
      rawCount: 0,
      cleanCount: 0,
      delayCount: 0,
    };
  }

  const sortedAll = intervals.map((x) => x.sec).sort((a, b) => a - b);
  let upperFence = maxFallbackSec;
  if (sortedAll.length >= 4) {
    const q1 = sortedAll[Math.floor(sortedAll.length * 0.25)];
    const q3 = sortedAll[Math.floor(sortedAll.length * 0.75)];
    const iqr = q3 - q1;
    if (iqr > 0) {
      upperFence = Math.min(maxFallbackSec, q3 + 1.5 * iqr);
    }
  }

  const cleanSec: number[] = [];
  let delayCount = 0;
  for (const item of intervals) {
    if (item.explicitDelay || item.sec > upperFence) {
      delayCount++;
    } else {
      cleanSec.push(item.sec);
    }
  }

  const rawAvgSec =
    Math.round((sortedAll.reduce((s, v) => s + v, 0) / sortedAll.length) * 10) / 10;
  const cleanAvgSec =
    cleanSec.length > 0
      ? Math.round((cleanSec.reduce((s, v) => s + v, 0) / cleanSec.length) * 10) / 10
      : null;
  const cleanSorted = [...cleanSec].sort((a, b) => a - b);
  const medianVal = medianOf(cleanSorted);
  const trailing = cleanSec.slice(-rollingWindow).sort((a, b) => a - b);
  const rollingVal = medianOf(trailing);

  return {
    rawAvgSec,
    cleanAvgSec,
    medianCadenceSec: medianVal !== null ? Math.round(medianVal * 10) / 10 : null,
    rollingMedianSec: rollingVal !== null ? Math.round(rollingVal * 10) / 10 : null,
    iqrUpperFenceSec: Math.round(upperFence * 10) / 10,
    rawCount: intervals.length,
    cleanCount: cleanSec.length,
    delayCount,
  };
}

export interface WilsonInterval {
  wins: number;
  total: number;
  ratePct: number | null;
  lowerPct: number | null;
  upperPct: number | null;
  posteriorMeanPct: number;
}

/**
 * Computes a Wilson score confidence interval (default 95%, z=1.96) and
 * Beta(1, 1) Laplace posterior mean for small-sample rate stability.
 */
export function computeWilsonInterval(wins: number, total: number, z = 1.96): WilsonInterval {
  const posteriorMeanPct = Math.round(((wins + 1) / (total + 2)) * 1000) / 10;
  if (total <= 0) {
    return {
      wins,
      total,
      ratePct: null,
      lowerPct: null,
      upperPct: null,
      posteriorMeanPct,
    };
  }
  const p = wins / total;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return {
    wins,
    total,
    ratePct: Math.round(p * 1000) / 10,
    lowerPct: Math.max(0, Math.round((center - margin) * 1000) / 10),
    upperPct: Math.min(100, Math.round((center + margin) * 1000) / 10),
    posteriorMeanPct,
  };
}

export interface WinProbabilityEstimate {
  fromStartProbA: number;
  currentProbA: number;
  monteCarloProbA: number;
  deltaPlus5PctServeHoldA: number;
  deltaPlus5PctReturnBreakA: number;
}

function solveGameWinProbDP(params: {
  scoreA: number;
  scoreB: number;
  servingTeam: TeamId;
  serverNumber: 1 | 2;
  targetScore: TargetScore;
  winByTwo: boolean;
  pointCap: number | null;
  scoringMode: ScoringMode;
  gameType: GameType;
  pServeA: number;
  pServeB: number;
}): number {
  const { targetScore, winByTwo, pointCap, scoringMode, gameType, pServeA, pServeB } = params;
  const minMargin = winByTwo ? 2 : 1;
  const deuceCap = pointCap ?? targetScore + 6;
  const memo = new Map<string, number>();

  const isTerminal = (a: number, b: number): number | null => {
    if (pointCap !== null) {
      if (a >= pointCap && a > b) return 1;
      if (b >= pointCap && b > a) return 0;
    }
    if (a >= targetScore && a - b >= minMargin) return 1;
    if (b >= targetScore && b - a >= minMargin) return 0;
    return null;
  };

  const dp = (a: number, b: number, srv: TeamId, srvNum: 1 | 2): number => {
    const term = isTerminal(a, b);
    if (term !== null) return term;

    // Normalize uncapped deuce >= targetScore-1 by clamping excess to avoid infinite recursion
    if (pointCap === null && winByTwo && a >= targetScore - 1 && b >= targetScore - 1 && a > deuceCap) {
      const diff = a - b;
      return dp(deuceCap, deuceCap - diff, srv, srvNum);
    }
    if (pointCap === null && winByTwo && a >= targetScore - 1 && b >= targetScore - 1 && b > deuceCap) {
      const diff = b - a;
      return dp(deuceCap - diff, deuceCap, srv, srvNum);
    }

    const key = `${a}|${b}|${srv}|${srvNum}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;

    const pWinServe = srv === 'A' ? pServeA : pServeB;
    const pWinA = srv === 'A' ? pWinServe : 1 - pWinServe;
    const pWinB = 1 - pWinA;

    let res = 0;
    if (scoringMode === 'rally') {
      const nextA = dp(a + 1, b, 'A', 1);
      const nextB = dp(a, b + 1, 'B', 1);
      res = pWinA * nextA + pWinB * nextB;
    } else if (srv === 'A') {
      const onWin = dp(a + 1, b, 'A', srvNum);
      const onLoss =
        gameType === 'doubles' && srvNum === 1 ? dp(a, b, 'A', 2) : dp(a, b, 'B', 1);
      res = pWinA * onWin + pWinB * onLoss;
    } else {
      const onWin = dp(a, b + 1, 'B', srvNum);
      const onLoss =
        gameType === 'doubles' && srvNum === 1 ? dp(a, b, 'B', 2) : dp(a, b, 'A', 1);
      res = pWinB * onWin + pWinA * onLoss;
    }

    // For side-out scoreless loops (0-0 transitions), memoize after iterative relaxation if needed
    memo.set(key, res);
    return res;
  };

  // Iterative value iteration over reachable states handles side-out cycles accurately
  const maxS = Math.max(targetScore, deuceCap) + 2;
  const table = new Map<string, number>();
  const getVal = (a: number, b: number, srv: TeamId, srvNum: 1 | 2): number => {
    const t = isTerminal(a, b);
    if (t !== null) return t;
    const effA = a > maxS - 2 && b > maxS - 2 ? maxS - 2 - Math.max(0, b - a) : Math.min(a, maxS);
    const effB = a > maxS - 2 && b > maxS - 2 ? maxS - 2 - Math.max(0, a - b) : Math.min(b, maxS);
    return table.get(`${effA}|${effB}|${srv}|${srvNum}`) ?? 0.5;
  };

  for (let iter = 0; iter < 40; iter++) {
    for (let a = maxS; a >= 0; a--) {
      for (let b = maxS; b >= 0; b--) {
        if (isTerminal(a, b) !== null) continue;
        for (const srv of ['A', 'B'] as const) {
          const srvNums: Array<1 | 2> =
            gameType === 'doubles' && scoringMode === 'side_out' ? [1, 2] : [1];
          for (const sn of srvNums) {
            const pWinServe = srv === 'A' ? pServeA : pServeB;
            let val: number;
            if (scoringMode === 'rally') {
              val =
                srv === 'A'
                  ? pWinServe * getVal(a + 1, b, 'A', 1) + (1 - pWinServe) * getVal(a, b + 1, 'B', 1)
                  : (1 - pWinServe) * getVal(a + 1, b, 'A', 1) + pWinServe * getVal(a, b + 1, 'B', 1);
            } else if (srv === 'A') {
              const onLoss =
                gameType === 'doubles' && sn === 1 ? getVal(a, b, 'A', 2) : getVal(a, b, 'B', 1);
              val = pWinServe * getVal(a + 1, b, 'A', sn) + (1 - pWinServe) * onLoss;
            } else {
              const onLoss =
                gameType === 'doubles' && sn === 1 ? getVal(a, b, 'B', 2) : getVal(a, b, 'A', 1);
              val = pWinServe * getVal(a, b + 1, 'B', sn) + (1 - pWinServe) * onLoss;
            }
            table.set(`${a}|${b}|${srv}|${sn}`, val);
          }
        }
      }
    }
  }

  void dp;
  return getVal(params.scoreA, params.scoreB, params.servingTeam, params.serverNumber);
}

/**
 * Estimates Team A win probability via Markov value iteration and deterministic Monte Carlo
 * simulation, including sensitivity to +5% serve-hold and return-break improvements.
 */
export function estimateWinProbability(params: {
  scoreA: number;
  scoreB: number;
  servingTeam: TeamId;
  serverNumber: 1 | 2;
  targetScore: TargetScore;
  winByTwo: boolean;
  pointCap?: number | null;
  scoringMode: ScoringMode;
  gameType: GameType;
  pServeWinA?: number;
  pServeWinB?: number;
  monteCarloTrials?: number;
}): WinProbabilityEstimate {
  const pServeA = Math.min(0.95, Math.max(0.05, params.pServeWinA ?? 0.5));
  const pServeB = Math.min(0.95, Math.max(0.05, params.pServeWinB ?? 0.5));
  const cap = params.pointCap ?? null;

  const baseInput = {
    targetScore: params.targetScore,
    winByTwo: params.winByTwo,
    pointCap: cap,
    scoringMode: params.scoringMode,
    gameType: params.gameType,
  };

  const fromStartProbA = solveGameWinProbDP({
    ...baseInput,
    scoreA: 0,
    scoreB: 0,
    servingTeam: 'A',
    serverNumber: params.gameType === 'doubles' && params.scoringMode === 'side_out' ? 2 : 1,
    pServeA,
    pServeB,
  });

  const currentProbA = solveGameWinProbDP({
    ...baseInput,
    scoreA: params.scoreA,
    scoreB: params.scoreB,
    servingTeam: params.servingTeam,
    serverNumber: params.serverNumber,
    pServeA,
    pServeB,
  });

  const plusServeProbA = solveGameWinProbDP({
    ...baseInput,
    scoreA: params.scoreA,
    scoreB: params.scoreB,
    servingTeam: params.servingTeam,
    serverNumber: params.serverNumber,
    pServeA: Math.min(0.95, pServeA + 0.05),
    pServeB,
  });

  const plusReturnProbA = solveGameWinProbDP({
    ...baseInput,
    scoreA: params.scoreA,
    scoreB: params.scoreB,
    servingTeam: params.servingTeam,
    serverNumber: params.serverNumber,
    pServeA,
    pServeB: Math.max(0.05, pServeB - 0.05),
  });

  // Deterministic LCG Monte Carlo simulation from current state
  const trials = params.monteCarloTrials ?? 400;
  let seed = 1337 + params.scoreA * 31 + params.scoreB * 17;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  let winsA = 0;
  const minMargin = params.winByTwo ? 2 : 1;
  for (let t = 0; t < trials; t++) {
    let a = params.scoreA;
    let b = params.scoreB;
    let srv = params.servingTeam;
    let sn = params.serverNumber;
    for (let step = 0; step < 200; step++) {
      if (cap !== null && (a >= cap || b >= cap)) {
        if (a > b) winsA++;
        break;
      }
      if (a >= params.targetScore && a - b >= minMargin) {
        winsA++;
        break;
      }
      if (b >= params.targetScore && b - a >= minMargin) {
        break;
      }
      const pWinServe = srv === 'A' ? pServeA : pServeB;
      const serverWon = rand() < pWinServe;
      if (params.scoringMode === 'rally') {
        if (serverWon) {
          if (srv === 'A') a++;
          else b++;
        } else {
          srv = srv === 'A' ? 'B' : 'A';
          sn = 1;
          if (srv === 'A') a++;
          else b++;
        }
      } else if (serverWon) {
        if (srv === 'A') a++;
        else b++;
      } else if (params.gameType === 'doubles' && sn === 1) {
        sn = 2;
      } else {
        srv = srv === 'A' ? 'B' : 'A';
        sn = 1;
      }
    }
  }

  return {
    fromStartProbA: Math.round(fromStartProbA * 1000) / 10,
    currentProbA: Math.round(currentProbA * 1000) / 10,
    monteCarloProbA: Math.round((winsA / trials) * 1000) / 10,
    deltaPlus5PctServeHoldA: Math.round((plusServeProbA - currentProbA) * 1000) / 10,
    deltaPlus5PctReturnBreakA: Math.round((plusReturnProbA - currentProbA) * 1000) / 10,
  };
}

export interface DetailedSituationalSplits {
  tiedRallies: { won: number; total: number; pct: number | null };
  trailingRallies: { won: number; total: number; pct: number | null };
  deficitComebackMatches: { won: number; total: number };
  postSideOutRallies: { won: number; total: number; pct: number | null };
  pressureServe: { won: number; total: number; pct: number | null };
  pressureReturn: { won: number; total: number; pct: number | null };
}

/** Computes rally-level situational and pressure splits (tied, trailing, comebacks, post-side-out, serve/return pressure). */
export function computeDetailedSituationalSplits(
  playerId: string,
  matches: Match[]
): DetailedSituationalSplits {
  let tiedWon = 0;
  let tiedTotal = 0;
  let trailWon = 0;
  let trailTotal = 0;
  let comebackWon = 0;
  let comebackTotal = 0;
  let postSideOutWon = 0;
  let postSideOutTotal = 0;
  let pServeWon = 0;
  let pServeTotal = 0;
  let pReturnWon = 0;
  let pReturnTotal = 0;

  for (const m of matches) {
    if (m.status !== 'completed' || !m.winner_team) continue;
    const part = m.participants.find((p) => p.player_id === playerId);
    if (!part) continue;
    const myTeam = part.team;
    const rallies = m.live_state?.rallies?.length ? m.live_state.rallies : m.rallies;
    if (!rallies || rallies.length === 0) continue;

    let prevA = 0;
    let prevB = 0;
    let trailed = false;

    for (let i = 0; i < rallies.length; i++) {
      const r = rallies[i];
      const serverTeam: TeamId =
        r.event_type === 'side_out' ? (r.serving_team === 'A' ? 'B' : 'A') : r.serving_team;
      const myScore = myTeam === 'A' ? prevA : prevB;
      const oppScore = myTeam === 'A' ? prevB : prevA;
      const wonRally = r.rally_winner === myTeam;

      if (myScore === oppScore) {
        tiedTotal++;
        if (wonRally) tiedWon++;
      } else if (myScore < oppScore) {
        trailed = true;
        trailTotal++;
        if (wonRally) trailWon++;
      }

      if (i > 0 && rallies[i - 1].event_type === 'side_out') {
        postSideOutTotal++;
        if (wonRally) postSideOutWon++;
      }

      const isLatePressure = Math.max(prevA, prevB) >= m.target_score - 2;
      if (isLatePressure) {
        if (serverTeam === myTeam) {
          pServeTotal++;
          if (wonRally) pServeWon++;
        } else {
          pReturnTotal++;
          if (wonRally) pReturnWon++;
        }
      }

      prevA = r.team_a_score;
      prevB = r.team_b_score;
    }

    if (trailed) {
      comebackTotal++;
      if (m.winner_team === myTeam) comebackWon++;
    }
  }

  const pct = (w: number, t: number) => (t > 0 ? Math.round((w / t) * 1000) / 10 : null);
  return {
    tiedRallies: { won: tiedWon, total: tiedTotal, pct: pct(tiedWon, tiedTotal) },
    trailingRallies: { won: trailWon, total: trailTotal, pct: pct(trailWon, trailTotal) },
    deficitComebackMatches: { won: comebackWon, total: comebackTotal },
    postSideOutRallies: {
      won: postSideOutWon,
      total: postSideOutTotal,
      pct: pct(postSideOutWon, postSideOutTotal),
    },
    pressureServe: { won: pServeWon, total: pServeTotal, pct: pct(pServeWon, pServeTotal) },
    pressureReturn: { won: pReturnWon, total: pReturnTotal, pct: pct(pReturnWon, pReturnTotal) },
  };
}

/**
 * Computes Objective Slugging% (SLG%) from rally win/loss entries and `outcome_tag`:
 * - 2 bases: rally won with `'winner'` or `'ace'` (Direct Finish)
 * - 1 base: rally won with `null`, `'net'`, `'out'`, or `'service_fault'` (Standard Rally Win)
 * - 0 bases: rally lost
 */
export function computeObjectiveSluggingForEntries(
  entries: Array<{ won: boolean; outcomeTag?: RallyOutcomeTag | null }>
): ObjectiveSluggingStats {
  const n = entries.length;
  if (n === 0) {
    return {
      sluggingPct: null,
      directFinishCount: 0,
      standardWinCount: 0,
      totalBases: 0,
      sluggingSampleSize: 0,
    };
  }

  let directFinishCount = 0;
  let standardWinCount = 0;
  for (const entry of entries) {
    if (!entry.won) continue;
    if (entry.outcomeTag === 'winner' || entry.outcomeTag === 'ace') {
      directFinishCount += 1;
    } else {
      standardWinCount += 1;
    }
  }

  const totalBases = directFinishCount * 2 + standardWinCount;
  const sluggingPct = Math.round((totalBases / n) * 1000) / 10;
  return {
    sluggingPct,
    directFinishCount,
    standardWinCount,
    totalBases,
    sluggingSampleSize: n,
  };
}

/** Computes Objective Slugging% (SLG%) for `team` across a rally log. */
export function computeObjectiveSlugging(
  rallies: Pick<RallyEvent, 'rally_winner' | 'outcome_tag'>[],
  team: TeamId
): ObjectiveSluggingStats {
  return computeObjectiveSluggingForEntries(
    rallies.map((r) => ({
      won: r.rally_winner === team,
      outcomeTag: r.outcome_tag ?? null,
    }))
  );
}

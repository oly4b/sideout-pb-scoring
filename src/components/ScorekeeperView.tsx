import {
  ArrowRight,
  Award,
  CheckCircle2,
  Eye,
  History,
  Home,
  LayoutGrid,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Pencil,
  Play,
  Redo2,
  RefreshCw,
  RotateCcw,
  Timer,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildMatchParticipants,
  computeMomentum,
  finishActiveInterruption,
  formatScoreCallout,
  getActiveServerPlayerId,
  getActiveServerSide,
  getMatchRalliesWithTags,
  getMaxTimeoutsPerTeam,
  getOutcomeTagLabel,
  isGamePoint,
  RALLY_OUTCOME_TAGS,
  recordRally,
  redoLastRally,
  startMatchInterruption,
  startNextBo3Game,
  swapServerManually,
  swapTeamBoxesManually,
  tagRallyOutcome,
  undoActiveInterruption,
  undoLastRally,
} from '../../shared/pickleballEngine';
import { computeDuprRatings, formatRating } from '../../shared/ratingEngine';
import type {
  GameType,
  Match,
  Player,
  RallyOutcomeTag,
  ScoringMode,
  TargetScore,
  TeamId,
} from '../../shared/types';
import { markScorekeeperForMatch, useLiveMatchSession } from '../hooks/useLiveMatchSession';
import { api } from '../lib/api';
import { copy, type Lang } from '../lib/i18n';
import { ScoreProgressionChart } from './history/ScoreProgressionChart';
import { MatchAnalyticsPanel } from './MatchAnalyticsPanel';
import { playRallySound, playUndoSound } from '../lib/soundEffects';
import { SideoutMatchStage } from './match/SideoutMatchStage';
import { TimeoutRadialClock, type ActiveTimeoutState } from './match/TimeoutRadialClock';

interface ScorekeeperViewProps {
  lang: Lang;
  players: Player[];
  matches: Match[];
  activeMatch: Match | null;
  inProgressMatches: Match[];
  defaultAutoSwitchEnds?: boolean;
  onSelectMatch: (match: Match | null) => void;
  onMatchUpdated: (match: Match) => void;
  onBackToSession?: (sessionId: string) => void;
  onOpenHistory?: () => void;
  onNotify: (msg: string) => void;
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** Live court/scoreboard scoring interface with quick-match setup, serialized persistence, and rally tagging. */
export function ScorekeeperView({
  lang,
  players,
  matches,
  activeMatch,
  inProgressMatches,
  defaultAutoSwitchEnds = false,
  onSelectMatch,
  onMatchUpdated,
  onBackToSession,
  onOpenHistory,
  onNotify,
}: ScorekeeperViewProps) {
  const t = copy[lang].scorekeeper;
  const playerMap = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const [gameType, setGameType] = useState<GameType>('doubles');
  const liveRatings = useMemo(
    () => computeDuprRatings(players, matches, gameType).ratings,
    [players, matches, gameType]
  );
  const displayPlayerRating = (p: Player) => {
    const r = liveRatings.get(p.id);
    return `${formatRating(r?.rating ?? null)} ${r?.wins ?? 0}-${r?.losses ?? 0}`;
  };

  const scoringMode: ScoringMode = 'side_out';
  const [targetScore, setTargetScore] = useState<TargetScore>(11);
  const [matchBestOf, setMatchBestOf] = useState<1 | 3>(1);
  const [hardCap15, setHardCap15] = useState(false);
  const winByTwo = targetScore === 11;
  const [autoSwitchEnds, setAutoSwitchEnds] = useState(false);
  const [teamA1, setTeamA1] = useState<string>(players[0]?.id ?? '');
  const [teamA2, setTeamA2] = useState<string>(players[1]?.id ?? '');
  const [teamB1, setTeamB1] = useState<string>(players[2]?.id ?? '');
  const [teamB2, setTeamB2] = useState<string>(players[3]?.id ?? '');
  const [creating, setCreating] = useState(false);

  const [viewMode, setViewMode] = useState<'court' | 'scoreboard'>('scoreboard');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [detailedStats, setDetailedStats] = useState(true);
  const [pendingTagSeq, setPendingTagSeq] = useState<number | null>(null);
  const [pendingTagChoice, setPendingTagChoice] = useState<RallyOutcomeTag | null>(null);
  const [timeoutSelectorOpen, setTimeoutSelectorOpen] = useState(false);
  const [confirmFinishOpen, setConfirmFinishOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const {
    liveState,
    setLiveState,
    saving,
    elapsedSeconds,
    spectatorMode,
    setSpectatorMode,
    endsState,
    toggleManualFlip,
    persistMatchState,
    finishMatchEarly,
  } = useLiveMatchSession({
    lang,
    activeMatch,
    autoSwitchEnds,
    defaultAutoSwitchEnds,
    onSyncDefaultAutoSwitch: setAutoSwitchEnds,
    onMatchUpdated,
    onNotify,
  });
  const setupShellRef = useRef<HTMLDivElement | null>(null);
  const scoringSurfaceRef = useRef<HTMLDivElement | null>(null);
  const fullscreenBoardRef = useRef<HTMLDivElement | null>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);

  useEffect(() => {
    const onFsChange = () => {
      setIsNativeFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  useEffect(() => {
    if (viewMode !== 'scoreboard') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.fullscreenElement) {
        setViewMode('court');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode]);

  const toggleNativeFullscreen = () => {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (mode: string) => Promise<void>;
      unlock?: () => void;
    };
    if (document.fullscreenElement) {
      orientation?.unlock?.();
      void document.exitFullscreen().catch(() => {});
      return;
    }
    void fullscreenBoardRef.current
      ?.requestFullscreen?.()
      .then(() => orientation?.lock?.('landscape')?.catch(() => {}))
      .catch(() => {});
  };

  useEffect(() => {
    if (viewMode !== 'scoreboard') {
      const orientation = screen.orientation as ScreenOrientation & { unlock?: () => void };
      orientation?.unlock?.();
    }
  }, [viewMode]);

  useEffect(() => {
    if (players.length >= 4 && !teamA1 && !teamB1) {
      setTeamA1(players[0].id);
      setTeamA2(players[1].id);
      setTeamB1(players[2].id);
      setTeamB2(players[3].id);
    }
  }, [players, teamA1, teamB1]);

  const isLiveReady = Boolean(activeMatch && liveState);
  const isMatchEnded = Boolean(liveState?.winnerTeam);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const courtAnchor = scoringSurfaceRef.current?.querySelector('[data-court-center-anchor="true"]');
      const target = isLiveReady ? (courtAnchor ?? scoringSurfaceRef.current) : setupShellRef.current;
      target?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'nearest',
      });
    }, isMatchEnded ? 100 : 60);
    return () => window.clearTimeout(timer);
  }, [activeMatch?.id, isLiveReady, isMatchEnded, viewMode]);

  useEffect(() => {
    setTimeoutSelectorOpen(false);
    setConfirmFinishOpen(false);
  }, [activeMatch?.id]);

  const activeIntr = liveState?.activeInterruption ?? null;
  const isGamePaused = activeIntr?.type === 'game_paused';
  const timeoutsUsed = liveState?.timeoutsUsed ?? { A: 0, B: 0 };

  useEffect(() => {
    if (!activeIntr || activeIntr.type !== 'timeout') return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 250);
    return () => window.clearInterval(timer);
  }, [activeIntr?.id, activeIntr?.type]);

  const activeTimeout: ActiveTimeoutState | null = useMemo(() => {
    if (!activeIntr || activeIntr.type !== 'timeout' || !activeIntr.team) return null;
    const totalSec = activeIntr.total_sec ?? 60;
    const startedMs = Date.parse(activeIntr.started_at);
    const elapsedSec = Number.isFinite(startedMs)
      ? Math.max(0, Math.floor((nowMs - startedMs) / 1000))
      : 0;
    return {
      team: activeIntr.team,
      totalSec,
      remainingSec: Math.max(0, totalSec - elapsedSec),
    };
  }, [activeIntr, nowMs]);

  useEffect(() => {
    if (
      !activeMatch ||
      !liveState ||
      spectatorMode ||
      !activeTimeout ||
      activeTimeout.remainingSec > 0
    ) {
      return;
    }
    const next = finishActiveInterruption(liveState, 'expired');
    if (next !== liveState) {
      setLiveState(next);
      persistMatchState(activeMatch, next, false);
    }
  }, [activeMatch, liveState, spectatorMode, activeTimeout?.remainingSec]);

  const maxTimeoutsPerTeam = getMaxTimeoutsPerTeam(liveState?.targetScore ?? 11);
  const timeoutsRemaining = {
    A: Math.max(0, maxTimeoutsPerTeam - timeoutsUsed.A),
    B: Math.max(0, maxTimeoutsPerTeam - timeoutsUsed.B),
  };

  const handleToggleGamePause = () => {
    if (!activeMatch || !liveState || liveState.winnerTeam || spectatorMode) return;
    if (isGamePaused) {
      const next = finishActiveInterruption(liveState, 'resumed');
      setLiveState(next);
      persistMatchState(activeMatch, next, false);
      return;
    }
    if (activeIntr) return;
    setTimeoutSelectorOpen(false);
    setConfirmFinishOpen(false);
    const next = startMatchInterruption(liveState, { type: 'game_paused' });
    setLiveState(next);
    persistMatchState(activeMatch, next, false);
  };

  const handleStartTimeout = (team: TeamId) => {
    if (!activeMatch || !liveState || spectatorMode) return;
    const next = startMatchInterruption(liveState, { type: 'timeout', team, totalSec: 60 });
    if (next === liveState) return;
    setNowMs(Date.now());
    setTimeoutSelectorOpen(false);
    setLiveState(next);
    persistMatchState(activeMatch, next, false);
  };

  const handleEndTimeout = () => {
    if (!activeMatch || !liveState || spectatorMode) return;
    const next = finishActiveInterruption(liveState, 'ended');
    if (next === liveState) return;
    setLiveState(next);
    persistMatchState(activeMatch, next, false);
  };

  const handleUndoTimeout = () => {
    if (!activeMatch || !liveState || spectatorMode || !activeTimeout) return;
    const next = undoActiveInterruption(liveState);
    if (next === liveState) return;
    setLiveState(next);
    if (soundEnabled) {
      void playUndoSound();
    }
    persistMatchState(activeMatch, next, false);
  };

  const exitLiveMatch = () => {
    if (!activeMatch) {
      onSelectMatch(null);
      return;
    }
    if (activeMatch.session_id && onBackToSession) {
      onBackToSession(activeMatch.session_id);
    } else {
      onSelectMatch(null);
    }
  };

  const handleConfirmFinishEarly = () => {
    setConfirmFinishOpen(false);
    void finishMatchEarly();
    exitLiveMatch();
  };

  const handleRally = (winner: TeamId) => {
    if (!activeMatch || !liveState || liveState.winnerTeam || activeTimeout || isGamePaused || spectatorMode) return;
    markScorekeeperForMatch(activeMatch.id, true);
    if (timeoutSelectorOpen) setTimeoutSelectorOpen(false);
    if (confirmFinishOpen) setConfirmFinishOpen(false);
    const next = recordRally(liveState, winner, activeMatch.id);
    setLiveState(next);
    if (soundEnabled) {
      void playRallySound(next);
    }
    if (detailedStats) {
      const lastSeq = next.rallies[next.rallies.length - 1]?.seq ?? null;
      setPendingTagSeq(lastSeq);
      setPendingTagChoice(null);
    } else if (pendingTagSeq !== null) {
      setPendingTagSeq(null);
      setPendingTagChoice(null);
    }
    persistMatchState(activeMatch, next, next.winnerTeam !== null);
  };

  const closeTagPrompt = () => {
    setPendingTagSeq(null);
    setPendingTagChoice(null);
  };

  const getTagTargetTeam = (tag: RallyOutcomeTag, rallyWinner: TeamId): TeamId => {
    if (tag === 'net' || tag === 'out') {
      return rallyWinner === 'A' ? 'B' : 'A';
    }
    return rallyWinner;
  };

  const getTeamPlayerIds = (team: TeamId): string[] => {
    if (!activeMatch) return [];
    return activeMatch.participants
      .filter((p) => p.team === team)
      .map((p) => p.player_id);
  };

  const handleTagRally = (tag: RallyOutcomeTag, playerId: string | null = null) => {
    if (!activeMatch || !liveState || pendingTagSeq === null) return;
    const next = tagRallyOutcome(liveState, pendingTagSeq, tag, playerId);
    setLiveState(next);
    closeTagPrompt();
    persistMatchState(activeMatch, next, next.winnerTeam !== null);
  };

  const handleNextBo3Game = () => {
    if (!activeMatch || !liveState || !liveState.awaitingNextGame || spectatorMode) return;
    closeTagPrompt();
    setTimeoutSelectorOpen(false);
    const teamAParts = activeMatch.participants.filter((p) => p.team === 'A');
    const teamBParts = activeMatch.participants.filter((p) => p.team === 'B');
    const next = startNextBo3Game(
      liveState,
      [teamAParts[0]?.player_id ?? null, teamAParts[1]?.player_id ?? null],
      [teamBParts[0]?.player_id ?? null, teamBParts[1]?.player_id ?? null]
    );
    setLiveState(next);
    persistMatchState(activeMatch, next, false);
  };

  const handleSelectTagOption = (tag: RallyOutcomeTag) => {
    if (!activeMatch || !liveState || pendingTagSeq === null) return;
    const taggedRally = liveState.rallies.find((r) => r.seq === pendingTagSeq);
    if (tag === 'ace' || tag === 'service_fault') {
      handleTagRally(tag, taggedRally?.serving_player_id ?? null);
      return;
    }
    const targetTeam = getTagTargetTeam(tag, taggedRally?.rally_winner ?? 'A');
    const teamPlayers = getTeamPlayerIds(targetTeam);
    if (liveState.gameType === 'singles' || teamPlayers.length <= 1) {
      handleTagRally(tag, teamPlayers[0] ?? null);
      return;
    }
    setPendingTagChoice(tag);
  };

  const handleUndo = () => {
    if (!activeMatch || !liveState || spectatorMode) return;
    if (activeTimeout) {
      handleUndoTimeout();
      return;
    }
    if (liveState.rallies.length === 0) return;
    closeTagPrompt();
    const teamAParts = activeMatch.participants.filter((p) => p.team === 'A');
    const teamBParts = activeMatch.participants.filter((p) => p.team === 'B');
    const next = undoLastRally(
      liveState,
      'A',
      [teamAParts[0]?.player_id ?? null, teamAParts[1]?.player_id ?? null],
      [teamBParts[0]?.player_id ?? null, teamBParts[1]?.player_id ?? null]
    );
    setLiveState(next);
    if (soundEnabled) {
      void playUndoSound();
    }
    persistMatchState(activeMatch, next);
  };

  const handleRedo = () => {
    if (!activeMatch || !liveState || liveState.redoStack.length === 0 || spectatorMode) return;
    const next = redoLastRally(liveState);
    setLiveState(next);
    persistMatchState(activeMatch, next);
  };

  const handleSwapServer = () => {
    if (!activeMatch || !liveState || liveState.winnerTeam || spectatorMode) return;
    const next = swapServerManually(liveState);
    setLiveState(next);
    persistMatchState(activeMatch, next);
  };

  const handleSwapBoxes = (team: TeamId) => {
    if (!activeMatch || !liveState || liveState.gameType !== 'doubles' || spectatorMode) return;
    const next = swapTeamBoxesManually(liveState, team);
    setLiveState(next);
    persistMatchState(activeMatch, next);
  };

  const handleRematch = async () => {
    if (!activeMatch) return;
    try {
      const created = await api.createMatch({
        session_id: activeMatch.session_id,
        round_number: activeMatch.round_number,
        court_number: activeMatch.court_number,
        game_type: activeMatch.game_type,
        scoring_mode: activeMatch.scoring_mode,
        target_score: activeMatch.target_score,
        win_by_two: activeMatch.win_by_two,
        team_a_name: activeMatch.team_a_name,
        team_b_name: activeMatch.team_b_name,
        participants: activeMatch.participants.map((p) => ({
          player_id: p.player_id,
          team: p.team,
          starting_side: p.starting_side,
        })),
      });
      onMatchUpdated(created);
      onSelectMatch(created);
      onNotify(lang === 'ja' ? '再戦を開始しました' : 'Rematch started');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to start rematch');
    }
  };

  const handleStartQuickMatch = async () => {
    const selectedIds =
      gameType === 'doubles' ? [teamA1, teamA2, teamB1, teamB2] : [teamA1, teamB1];
    if (selectedIds.some((id) => !id)) {
      onNotify('Select players for each slot to start');
      return;
    }
    if (new Set(selectedIds).size !== selectedIds.length) {
      onNotify('Each player can only occupy one slot');
      return;
    }

    const label = (id: string) => {
      const p = playerMap.get(id);
      return p?.nickname?.trim() || p?.name.split(' ')[0] || 'Player';
    };

    const teamAName = gameType === 'doubles' ? `${label(teamA1)} & ${label(teamA2)}` : label(teamA1);
    const teamBName = gameType === 'doubles' ? `${label(teamB1)} & ${label(teamB2)}` : label(teamB1);

    try {
      setCreating(true);
      const participants = buildMatchParticipants(
        gameType,
        [teamA1, teamA2],
        [teamB1, teamB2]
      );

      const created = await api.createMatch({
        game_type: gameType,
        scoring_mode: scoringMode,
        target_score: targetScore,
        win_by_two: winByTwo,
        point_cap: targetScore === 11 && hardCap15 ? 15 : null,
        best_of: matchBestOf,
        team_a_name: teamAName,
        team_b_name: teamBName,
        participants,
      });
      markScorekeeperForMatch(created.id, true);
      onMatchUpdated(created);
      onSelectMatch(created);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to start match');
    } finally {
      setCreating(false);
    }
  };

  const playerDisplay = (id: string | null, fallback: string) => {
    if (!id) return fallback;
    const p = playerMap.get(id);
    return p?.nickname?.trim() || p?.name.split(' ')[0] || fallback;
  };

  const activeSlotIds =
    gameType === 'doubles' ? [teamA1, teamA2, teamB1, teamB2] : [teamA1, teamB1];
  const hasDuplicatePlayers =
    activeSlotIds.some((id) => Boolean(id)) &&
    new Set(activeSlotIds.filter(Boolean)).size !== activeSlotIds.filter(Boolean).length;

  const isTakenInOtherSlot = (slot: 'A1' | 'A2' | 'B1' | 'B2', playerId: string) => {
    if (slot !== 'A1' && teamA1 === playerId) return true;
    if (gameType === 'doubles' && slot !== 'A2' && teamA2 === playerId) return true;
    if (slot !== 'B1' && teamB1 === playerId) return true;
    if (gameType === 'doubles' && slot !== 'B2' && teamB2 === playerId) return true;
    return false;
  };

  const handleSelectSlot = (slot: 'A1' | 'A2' | 'B1' | 'B2', nextId: string) => {
    const currentVal =
      slot === 'A1' ? teamA1 : slot === 'A2' ? teamA2 : slot === 'B1' ? teamB1 : teamB2;

    if (slot !== 'A1' && teamA1 === nextId) setTeamA1(currentVal);
    else if (gameType === 'doubles' && slot !== 'A2' && teamA2 === nextId) setTeamA2(currentVal);
    else if (slot !== 'B1' && teamB1 === nextId) setTeamB1(currentVal);
    else if (gameType === 'doubles' && slot !== 'B2' && teamB2 === nextId) setTeamB2(currentVal);

    if (slot === 'A1') setTeamA1(nextId);
    else if (slot === 'A2') setTeamA2(nextId);
    else if (slot === 'B1') setTeamB1(nextId);
    else setTeamB2(nextId);
  };

  // Match Setup View (compact session-scheduler aligned layout)
  if (!activeMatch || !liveState) {
    return (
      <div ref={setupShellRef} className="scorekeeper-shell">

        {inProgressMatches.length > 0 && (
          <section className="section-card is-confirmed">
            <div className="section-card-header">
              <div className="section-card-title">
                <Play size={16} />
                <h2>
                  {t.resumeTitle} ({inProgressMatches.length})
                </h2>
              </div>
              <span className="momo-lime-pill">{t.autoSaved}</span>
            </div>
            <div className="section-card-body">
              <div className="grid-2">
                {inProgressMatches.map((m) => (
                  <div key={m.id} className="court-matchup-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>
                        {m.team_a_name} vs {m.team_b_name}
                      </div>
                      <div
                        className="tabular-nums"
                        style={{ fontSize: '0.78rem', color: 'var(--ink-secondary)', marginTop: 2 }}
                      >
                        {m.court_number ? `Court ${m.court_number} · ` : ''}
                        {m.team_a_score} – {m.team_b_score} ·{' '}
                        {m.scoring_mode === 'side_out' ? 'Side-Out' : 'Rally'} ({m.target_score})
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-lime btn-sm"
                      onClick={() => onSelectMatch(m)}
                    >
                      <Play size={14} /> {t.resume}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        <section className="section-card is-strong-border">
          <div className="section-card-header">
            <div className="section-card-title">
              <LayoutGrid size={16} />
              <h2>{t.quickMatchTitle}</h2>
            </div>
            <div className="segmented" style={{ background: 'rgba(15, 23, 42, 0.45)', borderColor: 'rgba(255,255,255,0.15)' }}>
              <button
                type="button"
                className={`segmented-btn ${gameType === 'doubles' ? 'active' : ''}`}
                style={gameType === 'doubles' ? { background: 'var(--optic-lime)', color: 'var(--optic-lime-ink)' } : { color: 'rgba(255,255,255,0.78)' }}
                onClick={() => setGameType('doubles')}
              >
                {t.doubles}
              </button>
              <button
                type="button"
                className={`segmented-btn ${gameType === 'singles' ? 'active' : ''}`}
                style={gameType === 'singles' ? { background: 'var(--optic-lime)', color: 'var(--optic-lime-ink)' } : { color: 'rgba(255,255,255,0.78)' }}
                onClick={() => setGameType('singles')}
              >
                {t.singles}
              </button>
            </div>
          </div>
          <div className="section-card-body" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

          <div className="grid-2">
            <div
              style={{
                padding: 14,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--team-a-soft)',
                border: '1px solid rgba(29, 78, 216, 0.16)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontWeight: 800, fontSize: '0.8rem', color: 'var(--team-a)' }}>
                {t.teamALabel}
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="quick-a1">
                  {gameType === 'doubles' ? t.rightServer : t.playerA}
                </label>
                <select
                  id="quick-a1"
                  className="select"
                  value={teamA1}
                  onChange={(e) => handleSelectSlot('A1', e.target.value)}
                >
                  {players.map((p) => {
                    const taken = isTakenInOtherSlot('A1', p.id);
                    return (
                      <option key={p.id} value={p.id} disabled={taken}>
                        {p.name} ({displayPlayerRating(p)})
                        {taken ? (lang === 'ja' ? ' · 選択済み' : ' · Selected') : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
              {gameType === 'doubles' && (
                <div className="field-group">
                  <label className="field-label" htmlFor="quick-a2">
                    {t.leftPartner}
                  </label>
                  <select
                    id="quick-a2"
                    className="select"
                    value={teamA2}
                    onChange={(e) => handleSelectSlot('A2', e.target.value)}
                  >
                    {players.map((p) => {
                      const taken = isTakenInOtherSlot('A2', p.id);
                      return (
                        <option key={p.id} value={p.id} disabled={taken}>
                          {p.name} ({displayPlayerRating(p)})
                          {taken ? (lang === 'ja' ? ' · 選択済み' : ' · Selected') : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>

            <div
              style={{
                padding: 14,
                borderRadius: 'var(--radius-sm)',
                background: 'var(--team-b-soft)',
                border: '1px solid rgba(226, 87, 71, 0.2)',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <div style={{ fontWeight: 800, fontSize: '0.8rem', color: 'var(--team-b)' }}>
                {t.teamBLabel}
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="quick-b1">
                  {gameType === 'doubles' ? t.rightBox : t.playerB}
                </label>
                <select
                  id="quick-b1"
                  className="select"
                  value={teamB1}
                  onChange={(e) => handleSelectSlot('B1', e.target.value)}
                >
                  {players.map((p) => {
                    const taken = isTakenInOtherSlot('B1', p.id);
                    return (
                      <option key={p.id} value={p.id} disabled={taken}>
                        {p.name} ({displayPlayerRating(p)})
                        {taken ? (lang === 'ja' ? ' · 選択済み' : ' · Selected') : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
              {gameType === 'doubles' && (
                <div className="field-group">
                  <label className="field-label" htmlFor="quick-b2">
                    {t.leftBox}
                  </label>
                  <select
                    id="quick-b2"
                    className="select"
                    value={teamB2}
                    onChange={(e) => handleSelectSlot('B2', e.target.value)}
                  >
                    {players.map((p) => {
                      const taken = isTakenInOtherSlot('B2', p.id);
                      return (
                        <option key={p.id} value={p.id} disabled={taken}>
                          {p.name} ({displayPlayerRating(p)})
                          {taken ? (lang === 'ja' ? ' · 選択済み' : ' · Selected') : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}
            </div>
          </div>

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 14,
              alignItems: 'flex-end',
              justifyContent: 'space-between',
              paddingTop: 12,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
              <div className="field-group">
                <span className="field-label">{lang === 'ja' ? 'ベストオブ' : 'Best of'}</span>
                <div className="segmented">
                  {([1, 3] as const).map((bo) => (
                    <button
                      key={bo}
                      type="button"
                      className={`segmented-btn ${matchBestOf === bo ? 'active' : ''}`}
                      onClick={() => setMatchBestOf(bo)}
                    >
                      {bo}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-group">
                <span className="field-label">{t.playTo}</span>
                <div className="segmented">
                  {([5, 11] as TargetScore[]).map((pts) => (
                    <button
                      key={pts}
                      type="button"
                      className={`segmented-btn ${targetScore === pts ? 'active' : ''}`}
                      onClick={() => {
                        setTargetScore(pts);
                        if (pts === 5) {
                          setAutoSwitchEnds(false);
                          setHardCap15(false);
                        }
                      }}
                    >
                      {pts}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field-group">
                <span className="field-label">{lang === 'ja' ? 'オプション' : 'Options'}</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <span className="tag" style={{ minHeight: 36, padding: '0 12px', fontSize: '0.78rem' }}>
                    {targetScore === 5
                      ? lang === 'ja'
                        ? '5点先取'
                        : 'First to 5'
                      : lang === 'ja'
                        ? '2点差勝利'
                        : 'Win by 2'}
                  </span>

                  {targetScore === 11 && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={hardCap15}
                      className={`btn btn-sm ${hardCap15 ? 'btn-lime' : 'btn-secondary'}`}
                      style={{ borderRadius: 999, minHeight: 36 }}
                      onClick={() => setHardCap15((v) => !v)}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '999px',
                          background: hardCap15 ? '#0f172a' : 'var(--ink-muted)',
                          opacity: hardCap15 ? 0.85 : 0.45,
                        }}
                      />
                      {lang === 'ja' ? '15点上限' : 'Cap 15'}
                    </button>
                  )}

                  {matchBestOf !== 3 && targetScore !== 5 && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoSwitchEnds}
                      className={`btn btn-sm ${autoSwitchEnds ? 'btn-lime' : 'btn-secondary'}`}
                      style={{
                        borderRadius: 999,
                        minHeight: 36,
                      }}
                      onClick={() => setAutoSwitchEnds((v) => !v)}
                    >
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '999px',
                          background: autoSwitchEnds ? '#0f172a' : 'var(--ink-muted)',
                          opacity: autoSwitchEnds ? 0.85 : 0.45,
                        }}
                      />
                      {`${t.autoSwitchEnds} (${Math.ceil(targetScore / 2)})`}
                    </button>
                  )}

                  <button
                    type="button"
                    role="switch"
                    aria-checked={detailedStats}
                    className={`btn btn-sm ${detailedStats ? 'btn-lime' : 'btn-secondary'}`}
                    style={{ borderRadius: 999, minHeight: 36 }}
                    onClick={() => setDetailedStats((v) => !v)}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: '999px',
                        background: detailedStats ? '#0f172a' : 'var(--ink-muted)',
                        opacity: detailedStats ? 0.85 : 0.45,
                      }}
                    />
                    {lang === 'ja' ? '詳細統計' : 'Detailed Stats'}
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              id="btn-start-quick-match"
              className="btn btn-lime"
              style={{ minHeight: 38 }}
              onClick={handleStartQuickMatch}
              disabled={
                creating ||
                hasDuplicatePlayers ||
                players.length < (gameType === 'doubles' ? 4 : 2)
              }
            >
              <Play size={16} /> {t.startMatch}
            </button>
          </div>
          </div>
        </section>
      </div>
    );
  }

  // Live Scorekeeper Surface
  const callout = formatScoreCallout(liveState);
  const serverSide = getActiveServerSide(liveState);
  const serverPlayerId = getActiveServerPlayerId(liveState);
  const gamePointTeam = isGamePoint(liveState);
  const momentum = computeMomentum(liveState.rallies);

  // Hybrid chess-style advantage bar: 75% progress-weighted score lead + 25% recent 5-rally momentum
  const evalPercentA = (() => {
    if (liveState.winnerTeam === 'A') return 100;
    if (liveState.winnerTeam === 'B') return 0;
    const diff = liveState.teamAScore - liveState.teamBScore;
    const progress = Math.min(
      1,
      Math.max(liveState.teamAScore, liveState.teamBScore) / Math.max(1, liveState.targetScore)
    );
    const scale = 4.5 - 2.2 * progress;
    const serveEdge =
      liveState.rallies.length > 0 && liveState.scoringMode === 'side_out'
        ? liveState.servingTeam === 'A'
          ? 0.2
          : -0.2
        : 0;
    const scoreAdv = Math.tanh((diff + serveEdge) / scale);
    const lastFive = liveState.rallies.slice(-5);
    const recentNet =
      lastFive.length > 0
        ? lastFive.reduce((acc, r) => acc + (r.rally_winner === 'A' ? 1 : -1), 0) / 5
        : 0;
    const blended = 0.75 * scoreAdv + 0.25 * recentNet;
    return Math.max(4, Math.min(96, Math.round(50 + blended * 46)));
  })();

  const toggleViewMode = () => {
    if (viewMode === 'scoreboard') {
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      setViewMode('court');
    } else {
      setViewMode('scoreboard');
    }
  };

  const renderViewModeSlider = () => (
    <button
      type="button"
      role="switch"
      aria-checked={viewMode === 'scoreboard'}
      aria-label={lang === 'ja' ? 'コート・ボード表示切替' : 'Toggle court and board mode'}
      className={`view-mode-slider ${viewMode === 'scoreboard' ? 'is-board' : ''}`}
      onClick={toggleViewMode}
    >
      <span className="view-mode-thumb" aria-hidden="true" />
      <span className={`view-mode-option ${viewMode === 'court' ? 'is-active' : ''}`}>
        <LayoutGrid size={13} />
        {t.court}
      </span>
      <span className={`view-mode-option ${viewMode === 'scoreboard' ? 'is-active' : ''}`}>
        <Monitor size={13} />
        {t.board}
      </span>
    </button>
  );

  const renderEditModeSlider = () => (
    <button
      type="button"
      role="switch"
      aria-checked={!spectatorMode}
      aria-label={
        spectatorMode
          ? lang === 'ja'
            ? '観戦モード中（クリックで編集モードへ）'
            : 'Spectator mode (click to switch to edit mode)'
          : lang === 'ja'
            ? '編集モード中（クリックで観戦モードへ）'
            : 'Edit mode (click to switch to spectator mode)'
      }
      title={
        spectatorMode
          ? lang === 'ja'
            ? '観戦モード'
            : 'Spectator mode'
          : lang === 'ja'
            ? '編集モード'
            : 'Edit mode'
      }
      className={`edit-mode-slider ${spectatorMode ? 'is-spectator' : 'is-edit'}`}
      onClick={() => {
        if (!activeMatch) return;
        const nextSpec = !spectatorMode;
        setSpectatorMode(nextSpec);
        markScorekeeperForMatch(activeMatch.id, !nextSpec);
        if (nextSpec) setPendingTagSeq(null);
        onNotify(
          lang === 'ja'
            ? nextSpec
              ? '観戦モード（読み取り専用・自動同期）'
              : 'スコア入力モードに戻りました'
            : nextSpec
              ? 'Spectator mode (read-only live sync)'
              : 'Scorekeeper input enabled'
        );
      }}
    >
      <span className="edit-mode-thumb" aria-hidden="true" />
      <span className={`edit-mode-option ${!spectatorMode ? 'is-active' : ''}`}>
        <Pencil size={13} />
      </span>
      <span className={`edit-mode-option ${spectatorMode ? 'is-active' : ''}`}>
        <Eye size={14} />
      </span>
    </button>
  );

  return (
    <div className="scorekeeper-shell">
      <div className="scorekeeper-header-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              if (activeMatch.session_id && onBackToSession) {
                onBackToSession(activeMatch.session_id);
              } else {
                onSelectMatch(null);
              }
            }}
          >
            {activeMatch.session_id ? t.backSession : t.backSetup}
          </button>
          {activeMatch.court_number && (
            <span className="tag tag-live">
              R{activeMatch.round_number} · Court {activeMatch.court_number}
            </span>
          )}
          <span className="tag">
            {liveState.scoringMode === 'side_out' ? 'Side-Out' : 'Rally'} · {liveState.targetScore}
            {liveState.winByTwo
              ? liveState.pointCap
                ? ` (Win by 2 · Cap ${liveState.pointCap})`
                : ' (Win by 2)'
              : ''}
          </span>
          <span className="tag" style={{ fontFamily: 'var(--font-mono)' }}>
            {formatDuration(elapsedSeconds)}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {renderViewModeSlider()}
          <button
            type="button"
            className={`btn btn-sm ${detailedStats ? 'btn-lime' : 'btn-secondary'}`}
            aria-pressed={detailedStats}
            onClick={() => {
              const nextVal = !detailedStats;
              setDetailedStats(nextVal);
              if (!nextVal) {
                setPendingTagSeq(null);
              }
              onNotify(
                lang === 'ja'
                  ? nextVal
                    ? '詳細統計タグをオンにしました'
                    : '詳細統計タグをオフにしました'
                  : nextVal
                    ? 'Detailed rally tagging enabled'
                    : 'Detailed rally tagging disabled'
              );
            }}
          >
            {lang === 'ja' ? '詳細統計' : 'Stats'}: {detailedStats ? 'ON' : 'OFF'}
          </button>
          {renderEditModeSlider()}
          <button
            type="button"
            className={`btn btn-icon ${soundEnabled ? 'btn-lime' : 'btn-secondary'}`}
            onClick={() => {
              const nextSound = !soundEnabled;
              setSoundEnabled(nextSound);
              onNotify(
                lang === 'ja'
                  ? nextSound
                    ? '効果音をオンにしました'
                    : '効果音をミュートしました'
                  : nextSound
                    ? 'Sound effects enabled'
                    : 'Sound effects muted'
              );
            }}
            aria-label="Toggle sound effects"
            title={soundEnabled ? 'Mute sound effects' : 'Enable sound effects'}
          >
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
        </div>
      </div>

      {liveState.winnerTeam && viewMode === 'scoreboard' && (
        <div className="winner-banner">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Award size={26} />
            <div>
              <div style={{ fontWeight: 800, fontSize: '1.08rem' }}>
                {liveState.winnerTeam === 'A' ? activeMatch.team_a_name : activeMatch.team_b_name}{' '}
                {lang === 'ja' ? '勝利' : 'Wins'} {Math.max(liveState.teamAScore, liveState.teamBScore)} –{' '}
                {Math.min(liveState.teamAScore, liveState.teamBScore)}
              </div>
              <div style={{ fontSize: '0.82rem', opacity: 0.9 }}>
                {liveState.rallies.length} {t.ralliesLogged} · {formatDuration(elapsedSeconds)}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-lime btn-sm" onClick={handleRematch}>
              <RefreshCw size={14} /> {t.rematch}
            </button>
            {activeMatch.session_id && onBackToSession && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => onBackToSession(activeMatch.session_id!)}
              >
                {t.sessionHub}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Main Scoring Surface */}
      <div ref={scoringSurfaceRef} style={{ width: '100%' }}>
      {viewMode === 'court' ? (
        <SideoutMatchStage
          lang={lang}
          activeMatch={activeMatch}
          liveState={liveState}
          callout={callout}
          serverSide={serverSide}
          serverDisplayName={playerDisplay(
            serverPlayerId,
            liveState.servingTeam === 'A' ? activeMatch.team_a_name : activeMatch.team_b_name
          )}
          gamePointTeam={gamePointTeam}
          teamALabels={{
            right: playerDisplay(
              liveState.positions.teamA.right,
              liveState.gameType === 'singles' ? activeMatch.team_a_name || 'Player 1' : 'A1'
            ),
            left: playerDisplay(liveState.positions.teamA.left, 'A2'),
          }}
          teamBLabels={{
            right: playerDisplay(
              liveState.positions.teamB.right,
              liveState.gameType === 'singles' ? activeMatch.team_b_name || 'Player 2' : 'B1'
            ),
            left: playerDisplay(liveState.positions.teamB.left, 'B2'),
          }}
          autoSwitchEnds={activeMatch.target_score !== 5 && autoSwitchEnds}
          endsSwitched={endsState.endsSwitched}
          onToggleManualFlip={toggleManualFlip}
          onToggleAutoSwitchEnds={() => setAutoSwitchEnds((v) => !v)}
          saving={saving}
          onRally={handleRally}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onSwapServer={handleSwapServer}
          onSwapBoxes={handleSwapBoxes}
          onFinishEarly={handleConfirmFinishEarly}
          onNextGame={handleNextBo3Game}
          onRematch={handleRematch}
          activeTimeout={activeTimeout}
          timeoutsUsed={timeoutsUsed}
          maxTimeoutsPerTeam={maxTimeoutsPerTeam}
          onStartTimeout={handleStartTimeout}
          onUndoTimeout={handleUndoTimeout}
          onEndTimeout={handleEndTimeout}
          isGamePaused={isGamePaused}
          onToggleGamePause={handleToggleGamePause}
          onBack={exitLiveMatch}
        />
      ) : (
        <div ref={fullscreenBoardRef} className="fs-board-shell">
          {/* Top Bar */}
          <div className="fs-board-topbar">
            <div className="fs-board-meta">
              <span className="tag" style={{ fontSize: '0.82rem', fontWeight: 800 }}>
                {liveState.scoringMode === 'side_out'
                  ? lang === 'ja'
                    ? 'サイドアウト'
                    : 'SIDE-OUT'
                  : lang === 'ja'
                    ? 'ラリー'
                    : 'RALLY'}{' '}
                · {liveState.targetScore}
              </span>
              <span className="tag" style={{ fontSize: '0.82rem', fontVariantNumeric: 'tabular-nums' }}>
                {formatDuration(elapsedSeconds)}
              </span>
              <button
                type="button"
                id="btn-undo-rally"
                className="btn btn-secondary btn-icon"
                onClick={handleUndo}
                disabled={(liveState.rallies.length === 0 && !activeTimeout) || spectatorMode}
                aria-label={t.undo}
                title={t.undo}
              >
                <Undo2 size={18} />
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={handleRedo}
                disabled={liveState.redoStack.length === 0 || spectatorMode}
                aria-label={t.redo}
                title={t.redo}
              >
                <Redo2 size={18} />
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={handleSwapServer}
                disabled={Boolean(liveState.winnerTeam) || spectatorMode}
              >
                <RotateCcw size={14} /> {t.fixServer}
              </button>
              {!liveState.winnerTeam && !spectatorMode && (
                <div className="timeout-selector-anchor">
                  <button
                    type="button"
                    className={`btn btn-sm ${activeTimeout || timeoutSelectorOpen ? 'btn-lime' : 'btn-secondary'}`}
                    onClick={() => {
                      if (activeTimeout) return;
                      setTimeoutSelectorOpen((v) => !v);
                    }}
                    disabled={
                      Boolean(activeTimeout) ||
                      isGamePaused ||
                      Boolean(liveState.awaitingNextGame) ||
                      (timeoutsRemaining.A === 0 && timeoutsRemaining.B === 0)
                    }
                  >
                    <Timer size={14} /> {lang === 'ja' ? 'タイムアウト' : 'Timeout'}
                  </button>
                  {timeoutSelectorOpen && !activeTimeout && (
                    <div className="timeout-initiator-popover">
                      <span className="timeout-initiator-title">
                        {lang === 'ja' ? 'どちらのタイムアウト？' : 'Who called timeout?'}
                      </span>
                      <div className="timeout-initiator-choices">
                        <button
                          type="button"
                          className="timeout-initiator-btn is-team-a"
                          disabled={timeoutsRemaining.A === 0}
                          onClick={() => handleStartTimeout('A')}
                        >
                          <span>{activeMatch.team_a_name}</span>
                          <span className="timeout-used-badge">
                            {timeoutsRemaining.A}/{maxTimeoutsPerTeam}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="timeout-initiator-btn is-team-b"
                          disabled={timeoutsRemaining.B === 0}
                          onClick={() => handleStartTimeout('B')}
                        >
                          <span>{activeMatch.team_b_name}</span>
                          <span className="timeout-used-badge">
                            {timeoutsRemaining.B}/{maxTimeoutsPerTeam}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {!liveState.winnerTeam && !spectatorMode && (
                <button
                  type="button"
                  className={`btn btn-sm ${isGamePaused ? 'btn-lime' : 'btn-secondary'}`}
                  onClick={handleToggleGamePause}
                  disabled={Boolean(liveState.awaitingNextGame)}
                  title={lang === 'ja' ? '緊急中断 / 再開' : 'Emergency pause / resume'}
                >
                  {isGamePaused ? <Play size={14} /> : <Pause size={14} />}{' '}
                  {isGamePaused
                    ? lang === 'ja'
                      ? '再開'
                      : 'Resume'
                    : lang === 'ja'
                      ? '中断'
                      : 'Pause'}
                </button>
              )}
            </div>

            <div className="fs-board-callout-wrap">
              <span className="fs-board-callout-label">
                {liveState.winnerTeam ? t.finalScore : t.officialCallout}
              </span>
              <span className="fs-board-callout-digits" id="live-callout-display">
                {callout}
              </span>
            </div>

            <div className="fs-board-actions">
              {renderViewModeSlider()}
              <button
                type="button"
                className={`btn btn-sm ${detailedStats ? 'btn-lime' : 'btn-secondary'}`}
                aria-pressed={detailedStats}
                onClick={() => {
                  const nextVal = !detailedStats;
                  setDetailedStats(nextVal);
                  if (!nextVal) {
                    setPendingTagSeq(null);
                  }
                  onNotify(
                    lang === 'ja'
                      ? nextVal
                        ? '詳細統計タグをオンにしました'
                        : '詳細統計タグをオフにしました'
                      : nextVal
                        ? 'Detailed rally tagging enabled'
                        : 'Detailed rally tagging disabled'
                  );
                }}
              >
                {lang === 'ja' ? '詳細統計' : 'Stats'}: {detailedStats ? 'ON' : 'OFF'}
              </button>
              {renderEditModeSlider()}
              {liveState.winnerTeam ? (
                <button type="button" className="btn btn-lime btn-sm" onClick={handleRematch}>
                  <RefreshCw size={14} /> {t.rematch}
                </button>
              ) : (
                !spectatorMode && (
                  <div className="timeout-selector-anchor">
                    <button
                      type="button"
                      className={`btn btn-sm ${confirmFinishOpen ? 'btn-lime' : 'btn-primary'}`}
                      onClick={() => setConfirmFinishOpen((v) => !v)}
                      disabled={saving}
                    >
                      <CheckCircle2 size={14} /> {lang === 'ja' ? '終了' : 'Finish'}
                    </button>
                    {confirmFinishOpen && (
                      <div className="timeout-initiator-popover">
                        <span className="timeout-initiator-title">
                          {lang === 'ja' ? '試合を終了して保存しますか？' : 'Finish & exit match?'}
                        </span>
                        <div className="timeout-initiator-choices">
                          <button
                            type="button"
                            className="timeout-initiator-btn is-confirm-finish"
                            onClick={handleConfirmFinishEarly}
                          >
                            <span>{lang === 'ja' ? '終了する' : 'Finish'}</span>
                          </button>
                          <button
                            type="button"
                            className="timeout-initiator-btn is-cancel"
                            onClick={() => setConfirmFinishOpen(false)}
                          >
                            <span>{lang === 'ja' ? 'キャンセル' : 'Cancel'}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              )}
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={toggleNativeFullscreen}
                aria-label={isNativeFullscreen ? 'Exit browser fullscreen' : 'Enter browser fullscreen'}
                title={isNativeFullscreen ? 'Exit browser fullscreen' : 'Enter browser fullscreen'}
              >
                {isNativeFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            </div>
          </div>

          {/* Center Stage: Postgame Summary | Inline Rally Tagging | 5m-Readable Score Tiles */}
          {liveState.winnerTeam && pendingTagSeq === null ? (
            (() => {
              const postgameMatch: Match = {
                ...activeMatch,
                status: 'completed',
                team_a_score: liveState.teamAScore,
                team_b_score: liveState.teamBScore,
                winner_team: liveState.winnerTeam,
                duration_seconds: elapsedSeconds,
                live_state: liveState,
                rallies: liveState.rallies,
              };
              const postgameRallies = getMatchRalliesWithTags(postgameMatch);
              const winnerName =
                liveState.winnerTeam === 'A' ? activeMatch.team_a_name : activeMatch.team_b_name;

              const winnerColor =
                liveState.winnerTeam === 'A' ? 'var(--team-a)' : 'var(--team-b)';
              const winnerGlow =
                liveState.winnerTeam === 'A'
                  ? 'rgba(134, 239, 172, 0.16)'
                  : 'rgba(255, 138, 128, 0.16)';

              return (
                <div className="fs-board-postgame">
                  <div className="fs-board-postgame-left">
                    <div className="card fs-board-postgame-chart-card">
                      <div className="section-heading" style={{ marginBottom: 6 }}>
                        {lang === 'ja' ? 'スコア推移' : 'Score Progression'}
                      </div>
                      <ScoreProgressionChart match={postgameMatch} lang={lang} />
                    </div>

                    <div className="card fs-board-postgame-stats-card">
                      <MatchAnalyticsPanel match={postgameMatch} lang={lang} compact />
                    </div>
                  </div>

                  <div className="fs-board-postgame-right">
                    <div
                      className="fs-board-postgame-hero"
                      style={{
                        borderColor: winnerColor,
                        boxShadow: `0 0 24px ${winnerGlow}`,
                        background: `linear-gradient(135deg, ${winnerGlow} 0%, rgba(15, 23, 42, 0.8) 70%)`,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <Award size={24} style={{ color: winnerColor, flexShrink: 0 }} />
                        <div>
                          <div style={{ fontWeight: 900, fontSize: '1.1rem', color: winnerColor }}>
                            {winnerName} {lang === 'ja' ? 'の勝利！' : 'Wins!'}
                          </div>
                          <div style={{ fontSize: '0.78rem', color: 'var(--ink-muted)' }}>
                            {liveState.rallies.length} {t.ralliesLogged} · {formatDuration(elapsedSeconds)}
                          </div>
                        </div>
                      </div>
                      <div
                        style={{
                          fontFamily: 'var(--font-display)',
                          fontSize: '1.9rem',
                          fontWeight: 900,
                          lineHeight: 1,
                          fontVariantNumeric: 'tabular-nums',
                          color: '#f8fafc',
                        }}
                      >
                        {liveState.teamAScore} – {liveState.teamBScore}
                      </div>
                    </div>

                    <div className="section-heading" style={{ margin: 0 }}>
                      {lang === 'ja'
                        ? `ラリー履歴 (${postgameRallies.length}ラリー)`
                        : `Point-by-Point Log (${postgameRallies.length})`}
                    </div>
                    <div className="fs-board-rally-scroll">
                      {postgameRallies.map((r) => (
                        <div key={r.id} className="rally-row">
                          <span style={{ color: 'var(--ink-muted)', fontWeight: 700, minWidth: 28 }}>
                            #{r.seq}
                          </span>
                          <span style={{ flex: 1, fontWeight: 600 }}>
                            <span
                              style={{
                                color: r.rally_winner === 'A' ? 'var(--team-a)' : 'var(--team-b)',
                                fontWeight: 800,
                              }}
                            >
                              {r.rally_winner === 'A'
                                ? activeMatch.team_a_name
                                : activeMatch.team_b_name}
                            </span>{' '}
                            <span style={{ color: 'var(--ink-muted)', fontWeight: 500 }}>
                              (
                              {r.event_type === 'point'
                                ? lang === 'ja'
                                  ? '得点'
                                  : 'Point'
                                : r.event_type === 'server_change'
                                  ? lang === 'ja'
                                    ? '2ndサーバー'
                                    : '2nd Server'
                                  : lang === 'ja'
                                    ? 'サイドアウト'
                                    : 'Side Out'}
                              )
                            </span>
                            {r.outcome_tag && (
                              <span
                                className="tag"
                                style={{ marginLeft: 6, fontSize: '0.7rem', padding: '1px 7px' }}
                              >
                                {getOutcomeTagLabel(r.outcome_tag, lang)}
                                {r.outcome_player_id
                                  ? ` · ${playerDisplay(r.outcome_player_id, '')}`
                                  : ''}
                              </span>
                            )}
                          </span>
                          <span className="rally-callout-mono">{r.callout}</span>
                        </div>
                      ))}
                    </div>
                    <div className="fs-board-postgame-actions">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => {
                          if (document.fullscreenElement) {
                            void document.exitFullscreen().catch(() => {});
                          }
                          onSelectMatch(null);
                        }}
                      >
                        <Home size={16} /> {lang === 'ja' ? 'ホームへ戻る' : 'Back Home'}
                      </button>
                      {activeMatch.session_id ? (
                        (() => {
                          const nextSessionMatch = matches
                            .filter(
                              (m) =>
                                m.session_id === activeMatch.session_id &&
                                m.id !== activeMatch.id &&
                                m.status !== 'completed'
                            )
                            .sort((a, b) => {
                              const roundDiff =
                                (a.round_number ?? Number.MAX_SAFE_INTEGER) -
                                (b.round_number ?? Number.MAX_SAFE_INTEGER);
                              if (roundDiff !== 0) return roundDiff;
                              const courtDiff =
                                (a.court_number ?? Number.MAX_SAFE_INTEGER) -
                                (b.court_number ?? Number.MAX_SAFE_INTEGER);
                              if (courtDiff !== 0) return courtDiff;
                              return a.started_at.localeCompare(b.started_at);
                            })[0];
                          return (
                            <button
                              type="button"
                              className="btn btn-lime"
                              onClick={() => {
                                if (nextSessionMatch) {
                                  onSelectMatch(nextSessionMatch);
                                  return;
                                }
                                if (document.fullscreenElement) {
                                  void document.exitFullscreen().catch(() => {});
                                }
                                onBackToSession?.(activeMatch.session_id!);
                              }}
                            >
                              {nextSessionMatch ? (
                                <>
                                  {lang === 'ja' ? '次の試合へ' : 'Next Game'} <ArrowRight size={16} />
                                </>
                              ) : (
                                <>
                                  {t.sessionHub} <ArrowRight size={16} />
                                </>
                              )}
                            </button>
                          );
                        })()
                      ) : (
                        <button
                          type="button"
                          className="btn btn-lime"
                          onClick={() => {
                            if (document.fullscreenElement) {
                              void document.exitFullscreen().catch(() => {});
                            }
                            onOpenHistory?.();
                          }}
                        >
                          <History size={16} /> {lang === 'ja' ? '対戦履歴へ' : 'Sessions History'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })()
          ) : pendingTagSeq !== null ? (
            (() => {
              const taggedRally = liveState.rallies.find((r) => r.seq === pendingTagSeq);
              const rallyWinner: TeamId = taggedRally?.rally_winner ?? 'A';
              const servingTeamWon = taggedRally ? taggedRally.event_type === 'point' : true;
              const servingTeamDuringRally: TeamId = servingTeamWon
                ? rallyWinner
                : rallyWinner === 'A'
                  ? 'B'
                  : 'A';

              const renderSideTags = (sideTeam: TeamId) => {
                const isWinner = sideTeam === rallyWinner;
                const isServer = sideTeam === servingTeamDuringRally;

                if (pendingTagChoice) {
                  const targetTeam = getTagTargetTeam(pendingTagChoice, rallyWinner);
                  if (sideTeam !== targetTeam) {
                    return (
                      <div className="fs-board-tag-stack">
                        <span
                          style={{
                            fontSize: '0.82rem',
                            fontWeight: 700,
                            color: 'var(--ink-muted)',
                            textAlign: 'center',
                          }}
                        >
                          {lang === 'ja'
                            ? `「${getOutcomeTagLabel(pendingTagChoice, 'ja')}」を選択中`
                            : `${getOutcomeTagLabel(pendingTagChoice, 'en')} selected`}
                        </span>
                      </div>
                    );
                  }
                  const teamPlayers = getTeamPlayerIds(targetTeam);
                  const tagLabel = getOutcomeTagLabel(pendingTagChoice, lang);
                  return (
                    <div className="fs-board-tag-stack">
                      <div
                        style={{
                          fontSize: '0.84rem',
                          fontWeight: 800,
                          color: 'var(--ink-primary)',
                          textAlign: 'center',
                          lineHeight: 1.3,
                        }}
                      >
                        {lang === 'ja'
                          ? `最後のタッチは誰ですか？（${tagLabel}）`
                          : `Who was the last touch? (${tagLabel})`}
                      </div>
                      {teamPlayers.map((pid) => (
                        <button
                          key={pid}
                          type="button"
                          className={`fs-board-tag-btn ${isWinner ? 'is-winner-tag' : 'is-error-tag'}`}
                          onClick={() => handleTagRally(pendingTagChoice, pid)}
                        >
                          {playerDisplay(pid, pid)}
                        </button>
                      ))}
                    </div>
                  );
                }

                const tagIds: RallyOutcomeTag[] = isWinner
                  ? isServer
                    ? ['ace', 'winner']
                    : ['winner']
                  : isServer
                    ? ['service_fault', 'net', 'out']
                    : ['net', 'out'];

                return (
                  <div className="fs-board-tag-stack">
                    {tagIds.map((tagId) => {
                      const def = RALLY_OUTCOME_TAGS.find((item) => item.id === tagId);
                      const label = def ? (lang === 'ja' ? def.ja : def.en) : tagId;
                      return (
                        <button
                          key={tagId}
                          type="button"
                          className={`fs-board-tag-btn ${isWinner ? 'is-winner-tag' : 'is-error-tag'}`}
                          onClick={() => handleSelectTagOption(tagId)}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                );
              };

              const activeFooterTeam = pendingTagChoice
                ? getTagTargetTeam(pendingTagChoice, rallyWinner)
                : null;

              return (
                <div className="fs-board-grid">
                  <div
                    className={`fs-board-tile ${rallyWinner === 'A' ? 'is-serving-a' : ''}`}
                    style={{ cursor: 'default' }}
                  >
                    <span className="fs-board-team-name" style={{ color: 'var(--team-a)' }}>
                      {activeMatch.team_a_name}
                    </span>
                    {renderSideTags('A')}
                    <div className="fs-board-tag-footer">
                      <span className={`fs-board-status-pill ${rallyWinner === 'A' ? 'is-active' : ''}`}>
                        {activeFooterTeam === 'A'
                          ? lang === 'ja'
                            ? '最後のタッチは？'
                            : 'Last touch?'
                          : rallyWinner === 'A'
                            ? lang === 'ja'
                              ? `ラリー #${pendingTagSeq} 獲得`
                              : `Won Rally #${pendingTagSeq}`
                            : lang === 'ja'
                              ? 'ミス・失点要因'
                              : 'Fault / Error'}
                      </span>
                      {pendingTagChoice ? (
                        activeFooterTeam === 'A' ? (
                          <button
                            type="button"
                            className="fs-board-tag-skip"
                            onClick={() => handleTagRally(pendingTagChoice, null)}
                          >
                            {lang === 'ja' ? 'チーム全体' : 'Team only'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="fs-board-tag-skip"
                            onClick={() => setPendingTagChoice(null)}
                          >
                            {lang === 'ja' ? '戻る' : 'Back'}
                          </button>
                        )
                      ) : (
                        rallyWinner !== 'A' && (
                          <button
                            type="button"
                            className="fs-board-tag-skip"
                            onClick={closeTagPrompt}
                          >
                            {lang === 'ja' ? 'スキップ' : 'Skip'}
                          </button>
                        )
                      )}
                    </div>
                  </div>

                  <div
                    className={`fs-board-tile ${rallyWinner === 'B' ? 'is-serving-b' : ''}`}
                    style={{ cursor: 'default' }}
                  >
                    <span className="fs-board-team-name" style={{ color: 'var(--team-b)' }}>
                      {activeMatch.team_b_name}
                    </span>
                    {renderSideTags('B')}
                    <div className="fs-board-tag-footer">
                      <span className={`fs-board-status-pill ${rallyWinner === 'B' ? 'is-active' : ''}`}>
                        {activeFooterTeam === 'B'
                          ? lang === 'ja'
                            ? '最後のタッチは？'
                            : 'Last touch?'
                          : rallyWinner === 'B'
                            ? lang === 'ja'
                              ? `ラリー #${pendingTagSeq} 獲得`
                              : `Won Rally #${pendingTagSeq}`
                            : lang === 'ja'
                              ? 'ミス・失点要因'
                              : 'Fault / Error'}
                      </span>
                      {pendingTagChoice ? (
                        activeFooterTeam === 'B' ? (
                          <button
                            type="button"
                            className="fs-board-tag-skip"
                            onClick={() => handleTagRally(pendingTagChoice, null)}
                          >
                            {lang === 'ja' ? 'チーム全体' : 'Team only'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="fs-board-tag-skip"
                            onClick={() => setPendingTagChoice(null)}
                          >
                            {lang === 'ja' ? '戻る' : 'Back'}
                          </button>
                        )
                      ) : (
                        rallyWinner !== 'B' && (
                          <button
                            type="button"
                            className="fs-board-tag-skip"
                            onClick={closeTagPrompt}
                          >
                            {lang === 'ja' ? 'スキップ' : 'Skip'}
                          </button>
                        )
                      )}
                    </div>
                  </div>
                </div>
              );
            })()
          ) : (
            <div className="fs-board-grid" style={{ position: 'relative' }}>
              {isGamePaused && (
                <div className="game-paused-overlay" role="dialog" aria-label={lang === 'ja' ? '試合中断中' : 'Game Paused'}>
                  <div className="game-paused-card">
                    <Pause size={28} />
                    <div className="game-paused-title">
                      {lang === 'ja' ? '試合中断中' : 'Game Paused'}
                    </div>
                  </div>
                </div>
              )}
              <button
                type="button"
                id="btn-rally-team-a"
                className={`fs-board-tile ${
                  liveState.winnerTeam === 'A' || (liveState.servingTeam === 'A' && !liveState.winnerTeam)
                    ? 'is-serving-a'
                    : ''
                } ${gamePointTeam === 'A' && !liveState.winnerTeam ? 'has-gp' : ''} ${
                  activeTimeout
                    ? activeTimeout.team === 'A'
                      ? 'is-timeout-active'
                      : 'is-timeout-muted'
                    : ''
                }`}
                style={{
                  opacity: liveState.winnerTeam && liveState.winnerTeam !== 'A' ? 0.45 : undefined,
                }}
                aria-disabled={Boolean(liveState.winnerTeam || activeTimeout || spectatorMode)}
                onClick={() => {
                  if (activeTimeout) return;
                  handleRally('A');
                }}
                disabled={Boolean(liveState.winnerTeam) || spectatorMode}
              >
                {gamePointTeam === 'A' && !liveState.winnerTeam && (
                  <span className="fs-board-gp-badge is-left">
                    {lang === 'ja' ? 'ゲームポイント' : 'GAME POINT'}
                  </span>
                )}
                <span className="fs-board-team-name" style={{ color: 'var(--team-a)' }}>
                  {activeMatch.team_a_name}
                </span>
                {activeTimeout?.team === 'A' ? (
                  <TimeoutRadialClock
                    timeout={activeTimeout}
                    lang={lang}
                    variant="tile"
                    onUndo={handleUndoTimeout}
                    onEnd={handleEndTimeout}
                  />
                ) : (
                  <span className="fs-board-score" style={{ color: 'var(--team-a)' }}>
                    {liveState.teamAScore}
                  </span>
                )}
                {liveState.servingTeam === 'A' && !liveState.winnerTeam ? (
                  <span className="fs-board-status-pill is-active">
                    {t.serving} · {playerDisplay(serverPlayerId, 'Server')}
                    {liveState.gameType === 'doubles' && liveState.scoringMode === 'side_out'
                      ? ` (#${liveState.serverNumber})`
                      : ''}
                    {' · '}
                    {serverSide === 'right' ? (lang === 'ja' ? '右' : 'R') : lang === 'ja' ? '左' : 'L'}
                  </span>
                ) : liveState.winnerTeam ? (
                  <span
                    className={`fs-board-status-pill ${liveState.winnerTeam === 'A' ? 'is-active' : ''}`}
                  >
                    {liveState.winnerTeam === 'A'
                      ? lang === 'ja'
                        ? '勝利'
                        : 'WINNER'
                      : lang === 'ja'
                        ? '試合終了'
                        : 'FINAL'}
                  </span>
                ) : (
                  <span className="fs-board-status-pill is-hint">{t.tapHere}</span>
                )}
              </button>

              <button
                type="button"
                id="btn-rally-team-b"
                className={`fs-board-tile ${
                  liveState.winnerTeam === 'B' || (liveState.servingTeam === 'B' && !liveState.winnerTeam)
                    ? 'is-serving-b'
                    : ''
                } ${gamePointTeam === 'B' && !liveState.winnerTeam ? 'has-gp' : ''} ${
                  activeTimeout
                    ? activeTimeout.team === 'B'
                      ? 'is-timeout-active'
                      : 'is-timeout-muted'
                    : ''
                }`}
                style={{
                  opacity: liveState.winnerTeam && liveState.winnerTeam !== 'B' ? 0.45 : undefined,
                }}
                aria-disabled={Boolean(liveState.winnerTeam || activeTimeout || spectatorMode)}
                onClick={() => {
                  if (activeTimeout) return;
                  handleRally('B');
                }}
                disabled={Boolean(liveState.winnerTeam) || spectatorMode}
              >
                {gamePointTeam === 'B' && !liveState.winnerTeam && (
                  <span className="fs-board-gp-badge is-right">
                    {lang === 'ja' ? 'ゲームポイント' : 'GAME POINT'}
                  </span>
                )}
                <span className="fs-board-team-name" style={{ color: 'var(--team-b)' }}>
                  {activeMatch.team_b_name}
                </span>
                {activeTimeout?.team === 'B' ? (
                  <TimeoutRadialClock
                    timeout={activeTimeout}
                    lang={lang}
                    variant="tile"
                    onUndo={handleUndoTimeout}
                    onEnd={handleEndTimeout}
                  />
                ) : (
                  <span className="fs-board-score" style={{ color: 'var(--team-b)' }}>
                    {liveState.teamBScore}
                  </span>
                )}
                {liveState.servingTeam === 'B' && !liveState.winnerTeam ? (
                  <span className="fs-board-status-pill is-active">
                    {t.serving} · {playerDisplay(serverPlayerId, 'Server')}
                    {liveState.gameType === 'doubles' && liveState.scoringMode === 'side_out'
                      ? ` (#${liveState.serverNumber})`
                      : ''}
                    {' · '}
                    {serverSide === 'right' ? (lang === 'ja' ? '右' : 'R') : lang === 'ja' ? '左' : 'L'}
                  </span>
                ) : liveState.winnerTeam ? (
                  <span
                    className={`fs-board-status-pill ${liveState.winnerTeam === 'B' ? 'is-active' : ''}`}
                  >
                    {liveState.winnerTeam === 'B'
                      ? lang === 'ja'
                        ? '勝利'
                        : 'WINNER'
                      : lang === 'ja'
                        ? '試合終了'
                        : 'FINAL'}
                  </span>
                ) : (
                  <span className="fs-board-status-pill is-hint">{t.tapHere}</span>
                )}
              </button>
            </div>
          )}

          {/* Bottom Chess-Style Advantage Bar */}
          <div className="fs-board-eval-wrap" aria-label="Match advantage bar">
            <div className="fs-board-eval-track">
              <div
                className="fs-board-eval-fill-a"
                style={{
                  width: `${evalPercentA}%`,
                  borderRadius: evalPercentA >= 100 ? 999 : '999px 0 0 999px',
                }}
              />
              <div className="fs-board-eval-center-tick" aria-hidden="true" />
            </div>
          </div>
        </div>
      )}
      </div>

      {/* Momentum Gauge */}
      <div className="card momentum-card">
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <span className="section-heading" style={{ margin: 0 }}>
            {t.momentum}
          </span>
          <div className="rally-dots">
            {momentum.lastFive.length === 0 ? (
              <span style={{ fontSize: '0.8rem', color: 'var(--ink-muted)' }}>
                {t.waitingRally}
              </span>
            ) : (
              momentum.lastFive.map((team, i) => (
                <span key={i} className={`rally-dot ${team === 'A' ? 'a' : 'b'}`}>
                  {team}
                </span>
              ))
            )}
            {momentum.streakTeam && momentum.streakCount >= 2 && (
              <span className="tag" style={{ marginLeft: 4 }}>
                {momentum.streakTeam === 'A' ? activeMatch.team_a_name : activeMatch.team_b_name}{' '}
                +{momentum.streakCount}
              </span>
            )}
          </div>
        </div>
        <div className="momentum-track">
          <div className="momentum-fill-a" style={{ width: `${momentum.teamAPercent}%` }} />
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: '0.78rem',
            fontWeight: 700,
            color: 'var(--ink-secondary)',
          }}
        >
          <span
            style={{
              color: 'var(--team-a)',
              opacity: momentum.teamAPercent < momentum.teamBPercent ? 0.5 : 1,
            }}
          >
            {activeMatch.team_a_name} ({momentum.teamAPercent}%)
          </span>
          <span
            style={{
              color: 'var(--team-b)',
              opacity: momentum.teamBPercent < momentum.teamAPercent ? 0.5 : 1,
            }}
          >
            {activeMatch.team_b_name} ({momentum.teamBPercent}%)
          </span>
        </div>
      </div>

      {pendingTagSeq !== null && viewMode !== 'scoreboard' && (() => {
        const taggedRally = liveState.rallies.find((r) => r.seq === pendingTagSeq);
        const rallyWinnerName = taggedRally
          ? taggedRally.rally_winner === 'A'
            ? activeMatch.team_a_name
            : activeMatch.team_b_name
          : '';
        const servingTeamWon = taggedRally ? taggedRally.event_type === 'point' : true;
        const visibleTags = RALLY_OUTCOME_TAGS.filter((tag) => {
          if (servingTeamWon && tag.id === 'service_fault') return false;
          if (!servingTeamWon && tag.id === 'ace') return false;
          return true;
        });

        const targetTeam = pendingTagChoice
          ? getTagTargetTeam(pendingTagChoice, taggedRally?.rally_winner ?? 'A')
          : null;
        const targetPlayers = targetTeam ? getTeamPlayerIds(targetTeam) : [];
        const targetTeamName =
          targetTeam === 'A'
            ? activeMatch.team_a_name
            : targetTeam === 'B'
              ? activeMatch.team_b_name
              : '';

        return (
          <div className="modal-backdrop" onClick={closeTagPrompt}>
            <div
              className="modal-card"
              style={{ maxWidth: 440 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="modal-header">
                <h2>
                  {lang === 'ja' ? `ラリー #${pendingTagSeq}` : `Rally #${pendingTagSeq}`}
                  {taggedRally ? ` · ${taggedRally.callout}` : ''}
                </h2>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  aria-label={lang === 'ja' ? 'スキップ' : 'Skip'}
                  onClick={closeTagPrompt}
                >
                  <X size={18} />
                </button>
              </div>

              <div className="modal-body">
                {pendingTagChoice ? (
                  <>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span className="tag" style={{ alignSelf: 'flex-start' }}>
                        {getOutcomeTagLabel(pendingTagChoice, lang)} · {targetTeamName}
                      </span>
                      <div style={{ fontSize: '1.02rem', fontWeight: 800, color: 'var(--ink-primary)' }}>
                        {lang === 'ja'
                          ? '最後のタッチは誰ですか？'
                          : 'Who was the last touch?'}
                      </div>
                      <div style={{ fontSize: '0.82rem', color: 'var(--ink-secondary)' }}>
                        {lang === 'ja'
                          ? `${targetTeamName}で「${getOutcomeTagLabel(pendingTagChoice, 'ja')}」を打った選手を選択してください`
                          : `Select the player on ${targetTeamName} who hit ${getOutcomeTagLabel(pendingTagChoice, 'en')}`}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: 8,
                      }}
                    >
                      {targetPlayers.map((pid) => (
                        <button
                          key={pid}
                          type="button"
                          className="btn btn-secondary"
                          style={{
                            minHeight: 52,
                            fontWeight: 800,
                            justifyContent: 'center',
                            fontSize: '0.92rem',
                          }}
                          onClick={() => handleTagRally(pendingTagChoice, pid)}
                        >
                          {playerDisplay(pid, pid)}
                        </button>
                      ))}
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setPendingTagChoice(null)}
                      >
                        {lang === 'ja' ? '戻る' : 'Back'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => handleTagRally(pendingTagChoice, null)}
                      >
                        {lang === 'ja' ? '指定せず保存' : 'Skip (Team only)'}
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                      <span className="tag" style={{ alignSelf: 'flex-start' }}>
                        {servingTeamWon
                          ? lang === 'ja'
                            ? 'サーブ側得点'
                            : 'Serving team scored'
                          : lang === 'ja'
                            ? 'レシーブ側ブレイク'
                            : 'Receiving team won rally'}
                      </span>
                      <div style={{ fontSize: '1.02rem', fontWeight: 800, color: 'var(--ink-primary)' }}>
                        {lang === 'ja'
                          ? `${rallyWinnerName} の決着方法は？`
                          : `How did ${rallyWinnerName} win this rally?`}
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                        gap: 8,
                      }}
                    >
                      {visibleTags.map((tag, idx) => {
                        const isOddLast = visibleTags.length % 2 === 1 && idx === visibleTags.length - 1;
                        return (
                          <button
                            key={tag.id}
                            type="button"
                            className="btn btn-secondary"
                            style={{
                              minHeight: 48,
                              fontWeight: 700,
                              justifyContent: 'center',
                              fontSize: '0.88rem',
                              gridColumn: isOddLast ? '1 / -1' : undefined,
                            }}
                            onClick={() => handleSelectTagOption(tag.id)}
                          >
                            {lang === 'ja' ? tag.ja : tag.en}
                          </button>
                        );
                      })}
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={closeTagPrompt}
                      >
                        {lang === 'ja' ? 'スキップ' : 'Skip'}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {liveState.rallies.length > 0 && (
        <div className="card">
          <MatchAnalyticsPanel
            match={{
              ...activeMatch,
              team_a_score: liveState.teamAScore,
              team_b_score: liveState.teamBScore,
              winner_team: liveState.winnerTeam,
              duration_seconds: elapsedSeconds,
              rallies: liveState.rallies,
            }}
            lang={lang}
            compact
          />
        </div>
      )}
    </div>
  );
}

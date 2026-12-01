import { useEffect, useMemo, useRef, useState } from 'react';
import {
  computeEndsSwitched,
  createInitialLiveState,
  finishActiveInterruption,
} from '../../shared/pickleballEngine';
import type { LiveGameState, Match } from '../../shared/types';
import { api, ConflictError } from '../lib/api';
import type { Lang } from '../lib/i18n';
import { supabaseClient } from '../lib/supabase';

const SCOREKEEPER_MATCHES_KEY = 'momodinks_scorekeeper_matches';

function readScorekeeperMatches(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(SCOREKEEPER_MATCHES_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((id): id is string => typeof id === 'string'))
      : new Set();
  } catch {
    return new Set();
  }
}

export function isScorekeeperForMatch(matchId: string): boolean {
  return readScorekeeperMatches().has(matchId);
}

export function markScorekeeperForMatch(matchId: string, isScorekeeper: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    const set = readScorekeeperMatches();
    if (isScorekeeper) set.add(matchId);
    else set.delete(matchId);
    const trimmed = Array.from(set).slice(-50);
    window.localStorage.setItem(SCOREKEEPER_MATCHES_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage errors
  }
}

interface PendingSave {
  match: Match;
  next: LiveGameState;
  durationSeconds: number;
}

export interface UseLiveMatchSessionOptions {
  lang: Lang;
  activeMatch: Match | null;
  autoSwitchEnds: boolean;
  defaultAutoSwitchEnds: boolean;
  isPaused?: boolean;
  onSyncDefaultAutoSwitch: (enabled: boolean) => void;
  onMatchUpdated: (match: Match) => void;
  onNotify: (msg: string) => void;
}

function getLiveMatchVersion(match: Pick<Match, 'live_state' | 'rallies'>): number {
  return match.live_state?.version ?? match.rallies.length;
}

/**
 * Manages live match state, serialized optimistic-concurrency persistence,
 * Supabase Realtime + polling sync, spectator mode, and court end-switching.
 */
export function useLiveMatchSession({
  lang,
  activeMatch,
  autoSwitchEnds,
  defaultAutoSwitchEnds,
  isPaused = false,
  onSyncDefaultAutoSwitch,
  onMatchUpdated,
  onNotify,
}: UseLiveMatchSessionOptions) {
  const [liveState, setLiveState] = useState<LiveGameState | null>(null);
  const [saving, setSaving] = useState(false);
  const [isResyncing, setIsResyncing] = useState(false);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [lastSyncedVersion, setLastSyncedVersion] = useState(0);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [spectatorMode, setSpectatorMode] = useState(false);
  const [manualFlip, setManualFlip] = useState(false);

  const pendingSaveRef = useRef<PendingSave | null>(null);
  const inFlightSaveRef = useRef<Promise<void> | null>(null);
  const isResyncingRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const baseVersionRef = useRef<number>(0);

  useEffect(() => {
    if (!activeMatch) {
      setLiveState(null);
      setElapsedSeconds(0);
      setManualFlip(false);
      setConflictNotice(null);
      setLastSyncedVersion(0);
      return;
    }

    const teamAParts = activeMatch.participants.filter((p) => p.team === 'A');
    const teamBParts = activeMatch.participants.filter((p) => p.team === 'B');

    const hydrated: LiveGameState =
      activeMatch.live_state ??
      createInitialLiveState({
        gameType: activeMatch.game_type,
        scoringMode: activeMatch.scoring_mode,
        targetScore: activeMatch.target_score,
        winByTwo: activeMatch.win_by_two,
        initialServingTeam: 'A',
        teamAPlayers: [teamAParts[0]?.player_id ?? null, teamAParts[1]?.player_id ?? null],
        teamBPlayers: [teamBParts[0]?.player_id ?? null, teamBParts[1]?.player_id ?? null],
      });

    setLiveState(hydrated);
    setManualFlip(false);
    setConflictNotice(null);
    const initialVer = hydrated.version ?? hydrated.rallies.length;
    baseVersionRef.current = initialVer;
    setLastSyncedVersion(initialVer);

    const joinAsSpectator =
      !isScorekeeperForMatch(activeMatch.id) &&
      activeMatch.status === 'in_progress' &&
      hydrated.rallies.length > 0;
    setSpectatorMode(joinAsSpectator);

    if (activeMatch.session_id) {
      onSyncDefaultAutoSwitch(defaultAutoSwitchEnds);
    }

    if (activeMatch.status === 'completed') {
      setElapsedSeconds(activeMatch.duration_seconds || 0);
    } else {
      const startedMs = new Date(activeMatch.started_at).getTime();
      setElapsedSeconds(
        Math.max(activeMatch.duration_seconds || 0, Math.floor((Date.now() - startedMs) / 1000))
      );
    }
  }, [activeMatch?.id]);

  useEffect(() => {
    if (
      !activeMatch ||
      !liveState ||
      liveState.winnerTeam ||
      activeMatch.status === 'completed' ||
      isPaused
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeMatch?.id, activeMatch?.status, liveState?.winnerTeam, isPaused]);

  useEffect(() => {
    if (!activeMatch || activeMatch.status === 'completed') return;
    let cancelled = false;

    const applyRemoteMatch = (candidate: Match, remoteVersion: number) => {
      if (
        remoteVersion > baseVersionRef.current ||
        (candidate.status === 'completed' && activeMatch.status !== 'completed')
      ) {
        baseVersionRef.current = remoteVersion;
        setLastSyncedVersion(remoteVersion);
        if (candidate.live_state) setLiveState(candidate.live_state);
        onMatchUpdated(candidate);
      }
    };

    const syncFromRemote = async () => {
      if (
        cancelled ||
        isResyncingRef.current ||
        inFlightSaveRef.current ||
        pendingSaveRef.current
      ) {
        return;
      }
      try {
        const fresh = await api.getMatch(activeMatch.id);
        if (
          cancelled ||
          isResyncingRef.current ||
          inFlightSaveRef.current ||
          pendingSaveRef.current
        ) {
          return;
        }
        applyRemoteMatch(fresh, getLiveMatchVersion(fresh));
      } catch {
        // ignore transient polling errors
      }
    };

    const channel = supabaseClient
      ? supabaseClient
          .channel(`match-live-${activeMatch.id}`)
          .on(
            'postgres_changes',
            {
              event: 'UPDATE',
              schema: 'public',
              table: 'matches',
              filter: `id=eq.${activeMatch.id}`,
            },
            (payload) => {
              if (
                cancelled ||
                isResyncingRef.current ||
                inFlightSaveRef.current ||
                pendingSaveRef.current
              ) {
                return;
              }
              const row = payload.new as Partial<Match> | undefined;
              const remoteLive = row?.live_state as LiveGameState | null | undefined;
              if (remoteLive) {
                const remoteVersion = remoteLive.version ?? remoteLive.rallies?.length ?? 0;
                applyRemoteMatch(
                  {
                    ...activeMatch,
                    status: row?.status ?? activeMatch.status,
                    team_a_score: row?.team_a_score ?? remoteLive.teamAScore,
                    team_b_score: row?.team_b_score ?? remoteLive.teamBScore,
                    winner_team:
                      row?.winner_team !== undefined ? row.winner_team : remoteLive.winnerTeam,
                    completed_at:
                      row?.completed_at !== undefined
                        ? row.completed_at
                        : activeMatch.completed_at,
                    duration_seconds: row?.duration_seconds ?? activeMatch.duration_seconds,
                    live_state: remoteLive,
                    rallies: remoteLive.rallies ?? activeMatch.rallies,
                  },
                  remoteVersion
                );
                return;
              }
              void syncFromRemote();
            }
          )
          .subscribe()
      : null;

    const pollMs = supabaseClient ? 8000 : 3500;
    const pollId = window.setInterval(() => {
      void syncFromRemote();
    }, pollMs);

    return () => {
      cancelled = true;
      window.clearInterval(pollId);
      if (channel && supabaseClient) {
        void supabaseClient.removeChannel(channel);
      }
    };
  }, [activeMatch?.id, activeMatch?.status, onMatchUpdated]);

  const commitMatchUpdate = async (
    match: Match,
    next: LiveGameState,
    durationSeconds: number,
    forceComplete = false
  ) => {
    const isDone = forceComplete || next.winnerTeam !== null;
    const isBo3Done = isDone && (next.bestOf ?? 1) === 3;
    const updated = await api.updateMatch(match.id, {
      status: isDone ? 'completed' : 'in_progress',
      team_a_score: isBo3Done ? (next.gamesWonA ?? 0) : next.teamAScore,
      team_b_score: isBo3Done ? (next.gamesWonB ?? 0) : next.teamBScore,
      winner_team: next.winnerTeam,
      completed_at: isDone ? new Date().toISOString() : null,
      duration_seconds: durationSeconds,
      live_state: next,
      rallies: next.rallies,
      expected_version: baseVersionRef.current,
    });
    const syncedVer = getLiveMatchVersion(updated);
    baseVersionRef.current = syncedVer;
    setLastSyncedVersion(syncedVer);
    onMatchUpdated(updated);
    return updated;
  };

  const handleSaveError = (err: unknown, fallbackMessage: string) => {
    if (err instanceof ConflictError && err.latestMatch) {
      isResyncingRef.current = true;
      setIsResyncing(true);
      try {
        const latest = err.latestMatch;
        pendingSaveRef.current = null;
        const latestVer = getLiveMatchVersion(latest);
        baseVersionRef.current = latestVer;
        setLastSyncedVersion(latestVer);
        if (latest.live_state) setLiveState(latest.live_state);
        onMatchUpdated(latest);
        const msg =
          lang === 'ja'
            ? '他の端末の最新スコアと同期しました'
            : 'Synced latest score from another device';
        setConflictNotice(msg);
        onNotify(msg);
      } finally {
        isResyncingRef.current = false;
        setIsResyncing(false);
      }
      return;
    }
    onNotify(err instanceof Error ? err.message : fallbackMessage);
  };

  const flushPendingSave = () => {
    if (inFlightSaveRef.current || !pendingSaveRef.current) {
      return inFlightSaveRef.current ?? Promise.resolve();
    }

    const run = async () => {
      try {
        setSaving(true);
        while (pendingSaveRef.current) {
          const payload = pendingSaveRef.current;
          pendingSaveRef.current = null;
          await commitMatchUpdate(payload.match, payload.next, payload.durationSeconds);
        }
      } catch (err) {
        handleSaveError(err, 'Failed to save rally');
      } finally {
        inFlightSaveRef.current = null;
        setSaving(false);
        if (pendingSaveRef.current) {
          void flushPendingSave();
        }
      }
    };

    const promise = run();
    inFlightSaveRef.current = promise;
    return promise;
  };

  const persistMatchState = (match: Match, next: LiveGameState, immediate = false) => {
    pendingSaveRef.current = { match, next, durationSeconds: elapsedSeconds };
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (immediate) {
      void flushPendingSave();
    } else {
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void flushPendingSave();
      }, 80);
    }
  };

  const finishMatchEarly = async () => {
    if (!activeMatch || !liveState || spectatorMode) return;
    const winner =
      liveState.teamAScore > liveState.teamBScore
        ? 'A'
        : liveState.teamBScore > liveState.teamAScore
          ? 'B'
          : null;
    try {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      pendingSaveRef.current = null;
      if (inFlightSaveRef.current) {
        await inFlightSaveRef.current.catch(() => undefined);
      }
      setSaving(true);
      const baseState = liveState.activeInterruption
        ? finishActiveInterruption(liveState, 'match_finished')
        : liveState;
      const finishedState: LiveGameState = {
        ...baseState,
        winnerTeam: winner,
        version: (baseState.version ?? baseState.rallies.length) + 1,
      };
      await commitMatchUpdate(activeMatch, finishedState, elapsedSeconds, true);
      setLiveState(finishedState);
      onNotify(lang === 'ja' ? '試合履歴を保存しました' : 'Match saved to game history');
    } catch (err) {
      handleSaveError(err, 'Unable to finish match');
    } finally {
      setSaving(false);
    }
  };

  const endsState = useMemo(
    () =>
      liveState
        ? computeEndsSwitched(liveState, autoSwitchEnds, manualFlip)
        : {
            endsSwitched: false,
            autoSwitched: false,
            switchThreshold: 6,
            hasBo3Game3HalfwaySwitch: false,
            game3Halfway: false,
          },
    [liveState, autoSwitchEnds, manualFlip]
  );

  return {
    liveState,
    setLiveState,
    saving,
    isResyncing,
    conflictNotice,
    clearConflictNotice: () => setConflictNotice(null),
    lastSyncedVersion,
    elapsedSeconds,
    spectatorMode,
    setSpectatorMode,
    manualFlip,
    toggleManualFlip: () => setManualFlip((prev) => !prev),
    endsState,
    persistMatchState,
    finishMatchEarly,
  };
}

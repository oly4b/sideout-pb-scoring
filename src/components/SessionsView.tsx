import {
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Crown,
  ExternalLink,
  MapPin,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Sparkles,
  Trash2,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { computeSessionHighlights } from '../../shared/pickleballEngine';
import {
  getTournamentRoundStageLabels,
  getTournamentStatus,
  isSinglesSessionFormat,
  isTournamentSessionFormat,
  sortTournamentStandings,
} from '../../shared/rotationEngine';
import { computeStandings } from '../../shared/statsEngine';
import { VENUES } from '../../shared/venues';
import type {
  GameType,
  Match,
  Player,
  SchedulerBookedSession,
  ScoringMode,
  Session,
  SessionFormat,
  TargetScore,
} from '../../shared/types';
import { api } from '../lib/api';
import { copy, type Lang } from '../lib/i18n';

interface SessionsViewProps {
  lang: Lang;
  sessions: Session[];
  players: Player[];
  selectedSessionId: string | null;
  onSelectSession: (id: string | null) => void;
  onOpenScorekeeper: (match: Match) => void;
  onRefreshAll: () => Promise<void>;
  onPlayerCreated: (player: Player) => void;
  onNotify: (msg: string) => void;
}

const FORMAT_META: Record<
  SessionFormat,
  { labelEn: string; labelJa: string; descEn: string; descJa: string }
> = {
  rotating_partners: {
    labelEn: 'Open Play',
    labelJa: 'オープンプレイ',
    descEn: 'Drop-in rotation with new partners each round & balanced sit-outs (min 4)',
    descJa: '毎ラウンド新しいペアで対戦・試合数と待機を均等化（最低4名）',
  },
  king_of_court: {
    labelEn: 'King of the Court',
    labelJa: 'キング・オブ・コート',
    descEn: 'Winners move up a court and split partners; losers move down (min 4)',
    descJa: '勝者が上位コートへ昇格＆ペア分割、敗者は下位コートへ移動（最低4名）',
  },
  set_partners: {
    labelEn: 'Set Partners',
    labelJa: '固定ペア総当り',
    descEn: 'Fixed pairs stay together and rotate opponents across rounds (min 4)',
    descJa: '固定ペアのまま対戦相手をローテーション（最低4名）',
  },
  doubles_tournament: {
    labelEn: 'Tournament',
    labelJa: 'トーナメント',
    descEn: 'Round robin seeding into a double-elimination bracket (min 4)',
    descJa: '総当り戦の成績でシード決め→ダブルエリミネーション（最低4名）',
  },
  singles: {
    labelEn: 'Casual Queue',
    labelJa: 'カジュアルキュー',
    descEn: '1v1 matchups rotating opponents & balanced sit-outs (min 3)',
    descJa: '1対1の対戦相手ローテーション・待機バランス自動調整（最低3名）',
  },
  singles_tournament: {
    labelEn: 'Tournament',
    labelJa: 'トーナメント',
    descEn: '1v1 round robin seeding into a double-elimination bracket (min 3)',
    descJa: '1v1総当り戦の成績でシード決め→ダブルエリミネーション（最低3名）',
  },
  open_play: {
    labelEn: 'Open Play',
    labelJa: 'オープンプレイ',
    descEn: 'Flexible drop-in rotation balancing games played and wait queue',
    descJa: '試合数と待機時間を均等化するドロップイン形式',
  },
};

const DOUBLES_FORMATS: SessionFormat[] = [
  'rotating_partners',
  'king_of_court',
  'set_partners',
  'doubles_tournament',
];

const SINGLES_FORMATS: SessionFormat[] = ['singles', 'singles_tournament'];

const AVATAR_COLORS = ['#1D4ED8', '#15803D', '#E25747', '#B45309', '#0E7490', '#BE185D', '#3F6212'];

function getSafeMapUrl(mapUrl: string | undefined, venueName: string): string {
  const trimmed = mapUrl?.trim() ?? '';
  if (trimmed && !trimmed.includes('maps.app.goo.gl')) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      // Fall through to search URL
    }
  }
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venueName)}`;
}

/** Session & rotation manager supporting scheduler sync, round generation, quick-score entry, and standings. */
export function SessionsView({
  lang,
  sessions,
  players,
  selectedSessionId,
  onSelectSession,
  onOpenScorekeeper,
  onRefreshAll,
  onPlayerCreated,
  onNotify,
}: SessionsViewProps) {
  const t = copy[lang].sessions;
  const playerMap = useMemo(() => new Map(players.map((p) => [p.id, p])), [players]);
  const [activeSession, setActiveSession] = useState<Session | null>(null);
  const [viewingRound, setViewingRound] = useState<number>(1);
  const [showCreateModal, setShowCreateModal] = useState(false);

  const [quickScoreMatch, setQuickScoreMatch] = useState<Match | null>(null);
  const [quickA, setQuickA] = useState('11');
  const [quickB, setQuickB] = useState('7');

  const [title, setTitle] = useState('');
  const [venueChoice, setVenueChoice] = useState<string>('mabi');
  const [manualCourtType, setManualCourtType] = useState<'indoor' | 'outdoor'>('indoor');
  const [location, setLocation] = useState('');
  const [sessionGameType, setSessionGameType] = useState<GameType>('doubles');
  const [format, setFormat] = useState<SessionFormat>('rotating_partners');
  const [courtsCount, setCourtsCount] = useState(2);
  const scoringMode: ScoringMode = 'side_out';
  const [targetScore, setTargetScore] = useState<TargetScore>(11);
  const winByTwo = targetScore === 11;
  const [autoSwitchEnds, setAutoSwitchEnds] = useState(false);
  const [checkedInIds, setCheckedInIds] = useState<string[]>([]);
  const [quickPlayerName, setQuickPlayerName] = useState('');
  const [busy, setBusy] = useState(false);
  const [schedulerSessions, setSchedulerSessions] = useState<SchedulerBookedSession[]>([]);
  const [syncingScheduler, setSyncingScheduler] = useState(false);
  const [expandedGoingKey, setExpandedGoingKey] = useState<string | null>(null);
  const [showAllSessions, setShowAllSessions] = useState(false);
  const [showAllBooked, setShowAllBooked] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Session | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [endSessionTarget, setEndSessionTarget] = useState<Session | null>(null);
  const [subMatch, setSubMatch] = useState<Match | null>(null);
  const [subOutId, setSubOutId] = useState<string>('');
  const [subInId, setSubInId] = useState<string>('');

  const loadSchedulerUpcoming = async () => {
    try {
      setSyncingScheduler(true);
      const data = await api.getSchedulerUpcoming();
      if (data.connected) {
        setSchedulerSessions(data.sessions);
      }
    } catch {
      // Ignore silent background sync errors
    } finally {
      setSyncingScheduler(false);
    }
  };

  useEffect(() => {
    void loadSchedulerUpcoming();
  }, []);

  const handleLoadBookedSession = async (booked: SchedulerBookedSession) => {
    try {
      setBusy(true);
      const byName = new Map<string, Player>();
      for (const p of players) {
        byName.set(p.name.trim().toLowerCase(), p);
        if (p.nickname?.trim()) {
          byName.set(p.nickname.trim().toLowerCase(), p);
        }
      }

      const yesAttendees = booked.attendees.filter((a) => a.status === 'yes');
      const resolvedIds: string[] = [];
      let createdCount = 0;

      for (const att of yesAttendees) {
        const key = att.attendee_name.trim().toLowerCase();
        const existing = byName.get(key);
        if (existing) {
          resolvedIds.push(existing.id);
        } else {
          const created = await api.createPlayer({
            name: att.attendee_name.trim(),
            skill_rating: null,
            avatar_color:
              AVATAR_COLORS[(players.length + createdCount) % AVATAR_COLORS.length],
          });
          createdCount++;
          byName.set(key, created);
          onPlayerCreated(created);
          resolvedIds.push(created.id);
        }
      }

      const shortDate = booked.date_key.slice(5).replace('-', '/');
      setTitle(
        `${shortDate} ${booked.venue_short_name} (${booked.start_hour}:00–${booked.end_hour}:00)`
      );
      const isKnownVenue = VENUES.some((v) => v.id === booked.venue_id);
      setVenueChoice(isKnownVenue ? booked.venue_id : 'other');
      setLocation(booked.venue_full_name);
      setAutoSwitchEnds(booked.court_type === 'outdoor');
      setSessionGameType('doubles');
      setFormat('rotating_partners');
      setCourtsCount(Math.max(1, Math.min(3, Math.floor(Math.max(4, resolvedIds.length) / 4))));
      setCheckedInIds(resolvedIds);
      setShowCreateModal(true);

      if (createdCount > 0) {
        onNotify(
          lang === 'ja'
            ? `${createdCount}名の参加者をロスターに追加しました`
            : `Imported ${createdCount} attendee(s) into roster`
        );
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load booked session');
    } finally {
      setBusy(false);
    }
  };

  const selectableSessions = useMemo(
    () => sessions.filter((s) => s.status !== 'completed'),
    [sessions]
  );

  useEffect(() => {
    const targetId =
      (selectedSessionId && selectableSessions.some((s) => s.id === selectedSessionId)
        ? selectedSessionId
        : null) ??
      selectableSessions[0]?.id ??
      null;
    if (!targetId) {
      setActiveSession(null);
      return;
    }
    const found = selectableSessions.find((s) => s.id === targetId) ?? null;
    setActiveSession(found);
    if (found) {
      setViewingRound(found.current_round);
    }
  }, [selectableSessions, selectedSessionId]);

  const openCreateModal = () => {
    const today = new Date().toLocaleDateString(lang === 'ja' ? 'ja-JP' : 'en-US', {
      weekday: 'long',
    });
    setTitle(lang === 'ja' ? `桃dinks ${today}セッション` : `桃dinks ${today} Open Play`);
    const defaultVenue = VENUES.find((v) => v.id === 'mabi') ?? VENUES[0];
    setVenueChoice(defaultVenue.id);
    setLocation(defaultVenue.fullName);
    setAutoSwitchEnds(defaultVenue.courtType === 'outdoor');
    setSessionGameType('doubles');
    setFormat('rotating_partners');
    setCourtsCount(Math.max(1, Math.min(3, Math.floor(players.length / 4))));
    setCheckedInIds(players.slice(0, Math.min(8, players.length)).map((p) => p.id));
    setShowCreateModal(true);
  };

  const toggleCheckedIn = (id: string) => {
    setCheckedInIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleQuickAddPlayer = async () => {
    const trimmed = quickPlayerName.trim();
    if (!trimmed) return;
    const duplicate = players.some(
      (p) => p.name.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) {
      onNotify(
        lang === 'ja'
          ? `${trimmed} はすでに登録されています`
          : `${trimmed} is already in the roster`
      );
      return;
    }
    try {
      const created = await api.createPlayer({
        name: trimmed,
        skill_rating: null,
        avatar_color: AVATAR_COLORS[players.length % AVATAR_COLORS.length],
      });
      onPlayerCreated(created);
      setCheckedInIds((prev) => [...prev, created.id]);
      setQuickPlayerName('');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to add player');
    }
  };

  const minPlayers = isSinglesSessionFormat(format) ? 3 : 4;
  const playersPerCourt = isSinglesSessionFormat(format) ? 2 : 4;
  const maxCourts = Math.max(1, Math.floor(checkedInIds.length / playersPerCourt));
  const effectiveCourtsCount = Math.min(courtsCount, maxCourts);

  const handleCreateSession = async () => {
    if (!title.trim() || checkedInIds.length < minPlayers) {
      onNotify(`Enter a session title and check in at least ${minPlayers} players`);
      return;
    }
    try {
      setBusy(true);
      const trimmedLoc = location.trim();
      const formattedLoc =
        venueChoice === 'other' && trimmedLoc
          ? /\b(indoor|outdoor)\b|屋内|屋外/i.test(trimmedLoc)
            ? trimmedLoc
            : `${trimmedLoc} (${manualCourtType === 'indoor' ? 'Indoor' : 'Outdoor'})`
          : trimmedLoc;
      const created = await api.createSession({
        title: title.trim(),
        location: formattedLoc || undefined,
        format,
        courts_count: effectiveCourtsCount,
        scoring_mode: scoringMode,
        target_score: targetScore,
        win_by_two: winByTwo,
        player_ids: checkedInIds,
      });
      await onRefreshAll();
      onSelectSession(created.id);
      setShowCreateModal(false);
      onNotify(`Session "${created.title}" created`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create session');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerateNextRound = async () => {
    if (!activeSession) return;
    try {
      setBusy(true);
      const res = await api.generateNextRound(activeSession.id);
      await onRefreshAll();
      setViewingRound(res.session.current_round);
      if (res.new_matches.length === 0 && isTournamentSessionFormat(activeSession.format)) {
        onNotify(lang === 'ja' ? 'トーナメント優勝が決定しました！' : 'Tournament complete!');
      } else {
        onNotify(`Round ${res.session.current_round} generated`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not generate next round');
    } finally {
      setBusy(false);
    }
  };

  const openSubstituteModal = (match: Match) => {
    const firstOut = match.participants[0]?.player_id ?? '';
    const matchPlayerIds = new Set(match.participants.map((p) => p.player_id));
    const defaultIn =
      sittingOutIds.find((id) => !matchPlayerIds.has(id)) ??
      activeSession?.players.find((sp) => sp.active && !matchPlayerIds.has(sp.player_id))?.player_id ??
      '';
    setSubMatch(match);
    setSubOutId(firstOut);
    setSubInId(defaultIn);
  };

  const handleConfirmSubstitute = async () => {
    if (!subMatch || !subOutId || !subInId || subOutId === subInId) return;
    try {
      setBusy(true);
      await api.substituteMatchPlayer(subMatch.id, subOutId, subInId);
      const outName = playerMap.get(subOutId)?.name.split(' ')[0] ?? 'Player';
      const inName = playerMap.get(subInId)?.name.split(' ')[0] ?? 'Player';
      setSubMatch(null);
      await onRefreshAll();
      onNotify(`Substituted ${outName} → ${inName}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to substitute player');
    } finally {
      setBusy(false);
    }
  };

  const handleEndSession = async () => {
    const target = endSessionTarget ?? activeSession;
    if (!target) return;
    try {
      setBusy(true);
      await api.endSession(target.id);
      setEndSessionTarget(null);
      await onRefreshAll();
      onNotify(lang === 'ja' ? 'セッションを完了にしました' : 'Session marked complete');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not end session');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteSession = async () => {
    if (!deleteTarget) return;
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') return;
    try {
      setBusy(true);
      await api.deleteSession(deleteTarget.id);
      if (activeSession?.id === deleteTarget.id) {
        onSelectSession(null);
      }
      setDeleteTarget(null);
      setDeleteConfirmText('');
      await onRefreshAll();
      onNotify(lang === 'ja' ? 'セッションを削除しました' : 'Session deleted');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not delete session');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveQuickScore = async () => {
    if (!quickScoreMatch) return;
    const a = Number(quickA);
    const b = Number(quickB);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a === b || a < 0 || b < 0) {
      onNotify('Scores must be non-negative and not tied');
      return;
    }
    try {
      setBusy(true);
      await api.quickScoreMatch(quickScoreMatch.id, a, b);
      await onRefreshAll();
      setQuickScoreMatch(null);
      onNotify('Court score saved & standings updated');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save score');
    } finally {
      setBusy(false);
    }
  };

  const sessionMatches = useMemo(() => activeSession?.matches ?? [], [activeSession?.matches]);
  const roundNumbers = useMemo(() => {
    const set = new Set<number>();
    for (const m of sessionMatches) {
      if (m.round_number) set.add(m.round_number);
    }
    if (activeSession) set.add(activeSession.current_round);
    return Array.from(set).sort((a, b) => a - b);
  }, [sessionMatches, activeSession]);

  const currentRoundMatches = useMemo(
    () =>
      sessionMatches
        .filter((m) => m.round_number === viewingRound)
        .sort((a, b) => (a.court_number ?? 99) - (b.court_number ?? 99)),
    [sessionMatches, viewingRound]
  );

  const tournamentStatus = useMemo(() => {
    if (!activeSession || !isTournamentSessionFormat(activeSession.format)) return null;
    return getTournamentStatus({
      format: activeSession.format,
      sessionPlayers: activeSession.players,
      previousMatches: sessionMatches,
      currentRound: activeSession.current_round,
    });
  }, [activeSession, sessionMatches]);

  const viewingRoundStage = useMemo(() => {
    if (!activeSession || !isTournamentSessionFormat(activeSession.format)) return null;
    return getTournamentRoundStageLabels({
      format: activeSession.format,
      sessionPlayers: activeSession.players,
      matches: sessionMatches,
      roundNumber: viewingRound,
    });
  }, [activeSession, sessionMatches, viewingRound]);

  const tournamentRoundIncomplete = useMemo(() => {
    if (!activeSession || !isTournamentSessionFormat(activeSession.format)) return false;
    return sessionMatches
      .filter((m) => m.round_number === activeSession.current_round)
      .some((m) => m.status !== 'completed');
  }, [activeSession, sessionMatches]);

  const sittingOutIds = useMemo(() => {
    if (!activeSession) return [];
    const playingIds = new Set(
      currentRoundMatches.flatMap((m) => m.participants.map((p) => p.player_id))
    );
    return activeSession.players
      .filter((sp) => sp.active && !playingIds.has(sp.player_id))
      .map((sp) => sp.player_id);
  }, [activeSession, currentRoundMatches]);

  const sessionStandings = useMemo(() => {
    if (!activeSession) return [];
    const ids = new Set(activeSession.players.map((sp) => sp.player_id));
    const sessionPlayers = players.filter((p) => ids.has(p.id));
    const base = computeStandings(sessionPlayers, sessionMatches);
    return sortTournamentStandings(base, {
      format: activeSession.format,
      sessionPlayers: activeSession.players,
      matches: sessionMatches,
      currentRound: activeSession.current_round,
    });
  }, [activeSession, players, sessionMatches]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Integrated Session Header Card (Matched to session-scheduler) */}
      <section className="section-card is-strong-border">
        <div className="section-card-header">
          <div className="section-card-title">
            <Users size={16} />
            <div>
              <h1>{t.title}</h1>
              <div className="section-card-sub">{t.subtitle}</div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {selectableSessions.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAllSessions((prev) => !prev)}
              >
                {showAllSessions
                  ? lang === 'ja'
                    ? '非表示'
                    : 'Hide all'
                  : lang === 'ja'
                    ? `すべて表示 (${selectableSessions.length})`
                    : `Show all (${selectableSessions.length})`}
              </button>
            )}
            <button
              type="button"
              id="btn-new-session"
              className="btn btn-lime btn-icon btn-sm"
              onClick={openCreateModal}
              aria-label={t.newSession}
              title={t.newSession}
            >
              <Plus size={16} />
            </button>
          </div>
        </div>

        {selectableSessions.length > 0 && showAllSessions && (
          <div className="section-subbar" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', gap: 8 }}>
            {selectableSessions.map((s) => (
              <button
                key={s.id}
                type="button"
                className={`nav-pill-btn ${activeSession?.id === s.id ? 'active' : ''}`}
                onClick={() => onSelectSession(s.id)}
              >
                {s.status === 'active' && (
                  <span
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: '50%',
                      background:
                        activeSession?.id === s.id ? 'var(--optic-lime)' : 'var(--brand-emerald)',
                    }}
                  />
                )}
                {s.title}
              </button>
            ))}
          </div>
        )}
      </section>

      {schedulerSessions.length > 0 && (
        <section className="section-card">
          <div className="section-card-header">
            <div className="section-card-title">
              <Calendar size={16} />
              <div>
                <h2 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 800 }}>
                  {lang === 'ja'
                    ? '確定済みセッション（Scheduler連携）'
                    : 'Booked Sessions (from Scheduler)'}
                </h2>
                <div className="section-card-sub">
                  {lang === 'ja'
                    ? '会場・日時・参加者を読み込んでセッションを作成'
                    : 'Load venue, date/time, and confirmed attendees directly'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAllBooked((prev) => !prev)}
              >
                {showAllBooked
                  ? lang === 'ja'
                    ? '非表示'
                    : 'Hide all'
                  : lang === 'ja'
                    ? `すべて表示 (${schedulerSessions.length})`
                    : `Show all (${schedulerSessions.length})`}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-icon btn-sm"
                onClick={() => void loadSchedulerUpcoming()}
                disabled={syncingScheduler}
                aria-label={lang === 'ja' ? '同期' : 'Sync'}
                title={lang === 'ja' ? '同期' : 'Sync'}
              >
                <RefreshCw size={14} className={syncingScheduler ? 'spin' : ''} />
              </button>
            </div>
          </div>
          {showAllBooked && (
            <div className="section-card-body">
              <div className="grid-2">
                {schedulerSessions.map((b) => {
                  const yesList = b.attendees.filter((a) => a.status === 'yes');
                  const isGoingOpen = expandedGoingKey === b.date_key;
                  return (
                    <div key={b.date_key} className="scheduler-booked-card">
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <span className="scheduler-booked-date">
                            <Calendar size={13} /> {b.date_key}
                          </span>
                          <span className="scheduler-booked-time">
                            <Clock size={12} /> {b.start_hour}:00–{b.end_hour}:00
                          </span>
                        </div>
                        <div className="scheduler-booked-venue">
                          <MapPin size={13} style={{ color: 'var(--brand-emerald)', flexShrink: 0 }} />
                          <span>{b.venue_full_name}</span>
                          <a
                            href={getSafeMapUrl(b.map_url, b.venue_full_name)}
                            target="_blank"
                            rel="noreferrer"
                            style={{ color: 'var(--sky-accent)', display: 'inline-flex', alignItems: 'center' }}
                            title={lang === 'ja' ? 'Google マップで開く' : 'Open in Google Maps'}
                          >
                            <ExternalLink size={12} />
                          </a>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                          <span className="scheduler-booked-type">
                            {b.court_type === 'indoor'
                              ? lang === 'ja'
                                ? '屋内'
                                : 'Indoor'
                              : lang === 'ja'
                                ? '屋外'
                                : 'Outdoor'}
                          </span>
                          <button
                            type="button"
                            className="scheduler-going-pill tactile-press"
                            style={{ cursor: yesList.length > 0 ? 'pointer' : 'default' }}
                            aria-expanded={yesList.length > 0 ? isGoingOpen : undefined}
                            onClick={() => {
                              if (yesList.length === 0) return;
                              setExpandedGoingKey((prev) => (prev === b.date_key ? null : b.date_key));
                            }}
                            title={
                              yesList.length > 0
                                ? lang === 'ja'
                                  ? 'タップして参加者を表示'
                                  : 'Tap to view players'
                                : undefined
                            }
                          >
                            {lang === 'ja' ? `参加 ${yesList.length}` : `Going: ${yesList.length}`}
                          </button>
                        </div>
                        {isGoingOpen && yesList.length > 0 && (
                          <div style={{ fontSize: '0.74rem', color: 'var(--ink-secondary)', marginTop: 5 }}>
                            {yesList.map((a) => a.attendee_name).join(', ')}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="btn btn-lime btn-sm"
                        onClick={() => void handleLoadBookedSession(b)}
                        disabled={busy}
                      >
                        <Plus size={13} /> {lang === 'ja' ? '読み込む' : 'Use'}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {!activeSession ? (
        <div className="card empty-state">
          <Users size={36} strokeWidth={1.6} />
          <div style={{ fontWeight: 800, fontSize: '1.05rem', color: 'var(--ink-primary)' }}>
            {lang === 'ja' ? 'まだセッションがありません' : 'No sessions yet'}
          </div>
          <button type="button" className="btn btn-primary" onClick={openCreateModal}>
            <Plus size={16} /> {t.newSession}
          </button>
        </div>
      ) : (
        <>
          {/* Active Session Confirmed Card (Matches Screenshot's Emerald-Bordered Session Card!) */}
          <div
            className={`card ${activeSession.status === 'active' ? 'card-confirmed' : ''}`}
            style={{ display: 'flex', flexDirection: 'column', gap: 14 }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: 12,
              }}
            >
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800 }}>
                    {activeSession.title}
                  </h2>
                  <span className={`tag ${activeSession.status === 'active' ? 'tag-live' : ''}`}>
                    {activeSession.status === 'active' ? t.activeBadge : t.completedBadge}
                  </span>
                  <span className="tag">
                    {activeSession.format === 'king_of_court' ? (
                      <Crown size={12} />
                    ) : (
                      <Shuffle size={12} />
                    )}
                    {lang === 'ja'
                      ? FORMAT_META[activeSession.format].labelJa
                      : FORMAT_META[activeSession.format].labelEn}
                  </span>
                </div>
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 14,
                    marginTop: 6,
                    fontSize: '0.83rem',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {activeSession.location && (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                      <MapPin size={14} /> {activeSession.location}
                    </span>
                  )}
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Users size={14} /> {activeSession.players.length}{' '}
                    {lang === 'ja' ? '名' : 'players'} · {activeSession.courts_count}{' '}
                    {lang === 'ja' ? 'コート' : activeSession.courts_count === 1 ? 'court' : 'courts'}
                  </span>
                  <span>
                    {activeSession.scoring_mode === 'side_out' ? 'Side-Out' : 'Rally'} ·{' '}
                    {activeSession.target_score}pt
                  </span>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {activeSession.status === 'active' && (
                  <>
                    <button
                      type="button"
                      id="btn-next-round"
                      className="btn btn-lime btn-sm"
                      onClick={handleGenerateNextRound}
                      disabled={busy || tournamentRoundIncomplete || tournamentStatus?.phase === 'completed'}
                      title={
                        tournamentRoundIncomplete
                          ? lang === 'ja'
                            ? '現在のラウンドの全試合を完了してください'
                            : 'Complete all current round matches first'
                          : undefined
                      }
                    >
                      <Sparkles size={14} />{' '}
                      {tournamentStatus?.phase === 'completed'
                        ? lang === 'ja'
                          ? '大会終了'
                          : 'Complete'
                        : `${t.nextRound} ${activeSession.current_round + 1}`}
                    </button>
                    <button
                      type="button"
                      id="btn-end-session"
                      className="btn btn-secondary btn-sm"
                      onClick={() => setEndSessionTarget(activeSession)}
                      disabled={busy}
                    >
                      <CheckCircle2 size={14} /> {t.endSession}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  id="btn-delete-session"
                  className="btn btn-danger btn-icon btn-sm"
                  onClick={() => {
                    setDeleteConfirmText('');
                    setDeleteTarget(activeSession);
                  }}
                  disabled={busy}
                  aria-label={lang === 'ja' ? 'セッションを削除' : 'Delete session'}
                  title={lang === 'ja' ? 'セッションを削除' : 'Delete session'}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>

            {/* Round Switcher Pills */}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div className="segmented">
                {roundNumbers.map((r) => {
                  const stageInfo =
                    activeSession && isTournamentSessionFormat(activeSession.format)
                      ? getTournamentRoundStageLabels({
                          format: activeSession.format,
                          sessionPlayers: activeSession.players,
                          matches: sessionMatches,
                          roundNumber: r,
                        })
                      : null;
                  return (
                    <button
                      key={r}
                      type="button"
                      className={`segmented-btn ${viewingRound === r ? 'active' : ''}`}
                      onClick={() => setViewingRound(r)}
                    >
                      {stageInfo
                        ? lang === 'ja'
                          ? `R${r} · ${stageInfo.roundLabel.ja}`
                          : `R${r} · ${stageInfo.roundLabel.shortEn}`
                        : lang === 'ja'
                          ? `第${r}ラウンド`
                          : `Round ${r}`}
                    </button>
                  );
                })}
              </div>
              {sittingOutIds.length > 0 && (
                <div style={{ fontSize: '0.82rem', color: 'var(--ink-secondary)' }}>
                  <strong>{t.sittingOut} (R{viewingRound}):</strong>{' '}
                  {sittingOutIds
                    .map((id) => playerMap.get(id)?.name.split(' ')[0] ?? 'Player')
                    .join(', ')}
                </div>
              )}
            </div>

            {tournamentStatus && (
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  paddingTop: 10,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="tag tag-live">
                    <Trophy size={12} />
                    {tournamentStatus.phase === 'round_robin'
                      ? lang === 'ja'
                        ? `総当り戦 (${Math.min(activeSession.current_round, tournamentStatus.rrRoundsCount)}/${tournamentStatus.rrRoundsCount})`
                        : `Round Robin (${Math.min(activeSession.current_round, tournamentStatus.rrRoundsCount)}/${tournamentStatus.rrRoundsCount})`
                      : tournamentStatus.phase === 'grand_final'
                        ? lang === 'ja'
                          ? 'グランドファイナル'
                          : 'Grand Final'
                        : tournamentStatus.phase === 'grand_final_reset'
                          ? lang === 'ja'
                            ? 'グランドファイナル再戦'
                            : 'Grand Final Reset'
                          : tournamentStatus.phase === 'completed'
                            ? lang === 'ja'
                              ? 'トーナメント終了'
                              : 'Tournament Complete'
                            : lang === 'ja'
                              ? 'ダブルエリミネーション'
                              : 'Double Elimination'}
                  </span>
                  {tournamentStatus.champion && (
                    <span className="tag" style={{ background: 'rgba(132, 204, 22, 0.18)', fontWeight: 800 }}>
                      🏆{' '}
                      {tournamentStatus.champion.members
                        .map((id) => playerMap.get(id)?.name.split(' ')[0] ?? 'Player')
                        .join(' & ')}
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {tournamentStatus.teams.map((team) => {
                    const label = team.members
                      .map((id) => playerMap.get(id)?.name.split(' ')[0] ?? 'Player')
                      .join(' & ');
                    const bracketTag =
                      tournamentStatus.phase === 'round_robin'
                        ? `${team.rrWins}-${team.rrLosses}`
                        : team.eliminated
                          ? 'OUT'
                          : `${team.bracket} (${team.deLosses}L)`;
                    return (
                      <span
                        key={team.key}
                        className="tag"
                        style={{
                          opacity: team.eliminated ? 0.45 : 1,
                          fontSize: '0.76rem',
                        }}
                      >
                        #{team.seed} {label} · {bracketTag}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Courts Grid */}
          <div className="grid-2">
            {currentRoundMatches.map((m) => (
              <div
                key={m.id}
                className={`card court-card ${m.status === 'in_progress' ? 'card-confirmed' : ''}`}
              >
                <div className="court-card-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 800, fontSize: '0.92rem' }}>
                      Court {m.court_number ?? 1}
                    </span>
                    {(() => {
                      const stage = viewingRoundStage?.matchLabels.get(m.id);
                      if (!stage) return null;
                      const isGrand = stage.shortEn === 'GF' || stage.shortEn === 'GF Reset';
                      return (
                        <span className={`tag ${isGrand ? 'tag-lime' : ''}`}>
                          {lang === 'ja' ? stage.ja : stage.en}
                        </span>
                      );
                    })()}
                    {activeSession.format === 'king_of_court' && m.court_number === 1 && (
                      <span className="tag tag-lime">
                        <Crown size={11} /> King Court
                      </span>
                    )}
                  </div>
                  <span className={`tag ${m.status === 'in_progress' ? 'tag-live' : ''}`}>
                    {m.status === 'completed'
                      ? lang === 'ja'
                        ? '試合終了'
                        : 'Final'
                      : m.status === 'in_progress'
                        ? lang === 'ja'
                          ? '進行中'
                          : 'In Progress'
                        : lang === 'ja'
                          ? '待機中'
                          : 'Ready'}
                  </span>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className={`court-matchup-row ${m.winner_team === 'A' ? 'winner' : ''}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span
                        style={{
                          width: 4,
                          height: 24,
                          borderRadius: 2,
                          background: 'var(--team-a)',
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>{m.team_a_name}</span>
                    </div>
                    <span className="court-matchup-score">{m.team_a_score}</span>
                  </div>

                  <div className={`court-matchup-row ${m.winner_team === 'B' ? 'winner' : ''}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                      <span
                        style={{
                          width: 4,
                          height: 24,
                          borderRadius: 2,
                          background: 'var(--team-b)',
                          flexShrink: 0,
                        }}
                      />
                      <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>{m.team_b_name}</span>
                    </div>
                    <span className="court-matchup-score">{m.team_b_score}</span>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => onOpenScorekeeper(m)}
                  >
                    <Play size={14} />{' '}
                    {m.status === 'completed'
                      ? t.reviewCourt
                      : m.status === 'in_progress'
                        ? t.resumeLive
                        : t.scoreLive}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setQuickScoreMatch(m);
                      setQuickA(String(m.team_a_score || activeSession.target_score));
                      setQuickB(String(m.team_b_score || Math.max(0, activeSession.target_score - 4)));
                    }}
                  >
                    {t.quickScore}
                  </button>
                  {m.status !== 'completed' && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => openSubstituteModal(m)}
                      title={lang === 'ja' ? 'プレイヤー交代' : 'Substitute player'}
                    >
                      <Shuffle size={13} /> {lang === 'ja' ? '交代' : 'Sub'}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {(() => {
            const highlights = computeSessionHighlights(activeSession, sessionMatches, players);
            if (!highlights.bestPair && !highlights.closestMatch && highlights.outdoorErrorSharePct === null) {
              return null;
            }
            return (
              <div
                className="card"
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 8,
                  alignItems: 'center',
                  padding: '10px 14px',
                }}
              >
                <span className="section-heading" style={{ margin: 0, marginRight: 4 }}>
                  {lang === 'ja' ? 'セッションハイライト' : 'Session Highlights'}
                </span>
                {highlights.bestPair && (
                  <span className="tag tag-lime">
                    {lang === 'ja' ? 'ベストペア' : 'Best Pair'}: {highlights.bestPair.names} (
                    {highlights.bestPair.wins}-{highlights.bestPair.losses})
                  </span>
                )}
                {highlights.closestMatch && (
                  <span className="tag">
                    {lang === 'ja' ? 'ベスト接戦' : 'Closest Match'}:{' '}
                    {highlights.closestMatch.teamAName} {highlights.closestMatch.scoreA}-
                    {highlights.closestMatch.scoreB} {highlights.closestMatch.teamBName}
                  </span>
                )}
                {highlights.outdoorErrorSharePct !== null && (
                  <span className="tag tag-peach">
                    {lang === 'ja'
                      ? `屋外アウト/サーブミス率: ${highlights.outdoorErrorSharePct}%`
                      : `Outdoor Out/Fault rate: ${highlights.outdoorErrorSharePct}%`}
                  </span>
                )}
              </div>
            );
          })()}

          {/* Live Session Standings */}
          <section className="section-card">
            <div className="section-card-header secondary">
              <div className="section-card-title">
                <Trophy size={16} />
                <h2>{t.standings}</h2>
              </div>
              <span className="section-card-sub">{t.rankNote}</span>
            </div>

            <div className="section-card-body" style={{ padding: 0 }}>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>{lang === 'ja' ? 'プレイヤー' : 'Player'}</th>
                    <th className="num">{lang === 'ja' ? '勝-敗' : 'W-L'}</th>
                    <th className="num">{lang === 'ja' ? '勝率' : 'Win %'}</th>
                    <th className="num">{lang === 'ja' ? '得点' : 'PF'}</th>
                    <th className="num">{lang === 'ja' ? '失点' : 'PA'}</th>
                    <th className="num">+/-</th>
                  </tr>
                </thead>
                <tbody>
                  {sessionStandings.map((row, idx) => (
                    <tr key={row.player_id}>
                      <td
                        style={{
                          fontWeight: 800,
                          color: idx === 0 ? 'var(--brand-emerald)' : 'var(--ink-muted)',
                        }}
                      >
                        {idx + 1}
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                          <span className="avatar avatar-sm" style={{ background: row.avatar_color }}>
                            {row.name
                              .split(' ')
                              .map((n) => n[0])
                              .join('')
                              .slice(0, 2)
                              .toUpperCase()}
                          </span>
                          <span style={{ fontWeight: 700 }}>{row.name}</span>
                        </div>
                      </td>
                      <td className="num">
                        {row.wins}-{row.losses}
                      </td>
                      <td className="num">{row.games_played > 0 ? `${row.win_pct}%` : '—'}</td>
                      <td className="num">{row.points_for}</td>
                      <td className="num">{row.points_against}</td>
                      <td
                        className={`num ${
                          row.point_diff > 0 ? 'diff-pos' : row.point_diff < 0 ? 'diff-neg' : ''
                        }`}
                      >
                        {row.point_diff > 0 ? `+${row.point_diff}` : row.point_diff}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </div>
          </section>
        </>
      )}

      {/* Quick Score Modal */}
      {quickScoreMatch && (
        <div className="modal-backdrop" onClick={() => setQuickScoreMatch(null)}>
          <div className="modal-card" style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{t.quickScore}</h2>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setQuickScoreMatch(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">
            <div className="grid-2">
              <div className="field-group">
                <label className="field-label" htmlFor="qs-a">
                  {quickScoreMatch.team_a_name}
                </label>
                <input
                  id="qs-a"
                  type="number"
                  min={0}
                  max={50}
                  className="input"
                  value={quickA}
                  onChange={(e) => setQuickA(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="qs-b">
                  {quickScoreMatch.team_b_name}
                </label>
                <input
                  id="qs-b"
                  type="number"
                  min={0}
                  max={50}
                  className="input"
                  value={quickB}
                  onChange={(e) => setQuickB(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setQuickScoreMatch(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveQuickScore}
                disabled={busy}
              >
                <Check size={15} /> Save Score
              </button>
            </div>
            </div>
          </div>
        </div>
      )}

      {/* Create Session Modal */}
      {showCreateModal && (
        <div className="modal-backdrop" onClick={() => setShowCreateModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>{t.newSession}</h2>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setShowCreateModal(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body">

            <div className="grid-2">
              <div className="field-group">
                <label className="field-label" htmlFor="sess-title">
                  {lang === 'ja' ? 'セッション名' : 'Session Name'}
                </label>
                <input
                  id="sess-title"
                  className="input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="sess-venue">
                  {lang === 'ja' ? '会場 / 体育館' : 'Courts / Venue'}
                </label>
                <select
                  id="sess-venue"
                  className="select"
                  value={venueChoice}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setVenueChoice(nextId);
                    if (nextId === 'other') {
                      setLocation('');
                      setManualCourtType('indoor');
                      setAutoSwitchEnds(false);
                    } else {
                      const found = VENUES.find((v) => v.id === nextId);
                      setLocation(found?.fullName ?? '');
                      setAutoSwitchEnds(found?.courtType === 'outdoor');
                    }
                  }}
                >
                  {VENUES.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.shortName} (
                      {v.courtType === 'indoor'
                        ? lang === 'ja'
                          ? '屋内'
                          : 'Indoor'
                        : lang === 'ja'
                          ? '屋外'
                          : 'Outdoor'}
                      )
                    </option>
                  ))}
                  <option value="other">
                    {lang === 'ja' ? '手入力 / その他' : 'Manual entry / Other'}
                  </option>
                </select>
                {venueChoice === 'other' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                    <input
                      id="sess-loc"
                      className="input"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder={
                        lang === 'ja' ? '会場名を入力...' : 'Enter custom venue name...'
                      }
                    />
                    <div className="segmented" style={{ width: '100%' }}>
                      {(['indoor', 'outdoor'] as const).map((type) => (
                        <button
                          key={type}
                          type="button"
                          className={`segmented-btn ${manualCourtType === type ? 'active' : ''}`}
                          style={{ flex: 1 }}
                          onClick={() => {
                            setManualCourtType(type);
                            setAutoSwitchEnds(type === 'outdoor');
                          }}
                        >
                          {type === 'indoor'
                            ? lang === 'ja'
                              ? '屋内 (Indoor)'
                              : 'Indoor'
                            : lang === 'ja'
                              ? '屋外 (Outdoor)'
                              : 'Outdoor'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="field-group">
              <span className="field-label">{lang === 'ja' ? '試合タイプ' : 'Game Type'}</span>
              <div
                role="radiogroup"
                aria-label={lang === 'ja' ? '試合タイプ' : 'Game Type'}
                className={`view-mode-slider ${sessionGameType === 'singles' ? 'is-board' : ''}`}
                style={{ alignSelf: 'flex-start' }}
              >
                <span className="view-mode-thumb" aria-hidden="true" />
                {(['doubles', 'singles'] as GameType[]).map((gt) => (
                  <button
                    key={gt}
                    type="button"
                    role="radio"
                    aria-checked={sessionGameType === gt}
                    className={`view-mode-option ${sessionGameType === gt ? 'is-active' : ''}`}
                    style={{ border: 0, background: 'transparent', cursor: 'pointer' }}
                    onClick={() => {
                      setSessionGameType(gt);
                      setFormat(gt === 'doubles' ? 'rotating_partners' : 'singles');
                    }}
                  >
                    {gt === 'doubles'
                      ? lang === 'ja'
                        ? 'ダブルス'
                        : 'Doubles'
                      : lang === 'ja'
                        ? 'シングルス'
                        : 'Singles'}
                  </button>
                ))}
              </div>
            </div>

            <div className="field-group">
              <span className="field-label">{lang === 'ja' ? '形式' : 'Format'}</span>
              <div className="grid-2">
                {(sessionGameType === 'doubles' ? DOUBLES_FORMATS : SINGLES_FORMATS).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className={`player-select-chip ${format === key ? 'selected' : ''}`}
                    style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 3, padding: 11 }}
                    onClick={() => setFormat(key)}
                  >
                    <span style={{ fontWeight: 800, fontSize: '0.86rem' }}>
                      {lang === 'ja' ? FORMAT_META[key].labelJa : FORMAT_META[key].labelEn}
                    </span>
                    <span
                      style={{
                        fontSize: '0.73rem',
                        fontWeight: 500,
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {lang === 'ja' ? FORMAT_META[key].descJa : FORMAT_META[key].descEn}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                gap: 10,
              }}
            >
              <div className="field-group">
                <label className="field-label" htmlFor="sess-courts">
                  {lang === 'ja' ? 'コート数' : 'Courts'}
                </label>
                <select
                  id="sess-courts"
                  className="select"
                  value={effectiveCourtsCount}
                  onChange={(e) => setCourtsCount(Number(e.target.value))}
                >
                  {[1, 2, 3, 4, 5, 6].map((n) => {
                    const tooMany = n > maxCourts;
                    return (
                      <option key={n} value={n} disabled={tooMany}>
                        {lang === 'ja'
                          ? `${n} コート${tooMany ? ` (要${n * playersPerCourt}名)` : ''}`
                          : `${n} ${n === 1 ? 'Court' : 'Courts'}${tooMany ? ` (needs ${n * playersPerCourt})` : ''}`}
                      </option>
                    );
                  })}
                </select>
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="sess-target">
                  {lang === 'ja' ? '勝利点' : 'Play To'}
                </label>
                <select
                  id="sess-target"
                  className="select"
                  value={targetScore}
                  onChange={(e) => {
                    const next = Number(e.target.value) as TargetScore;
                    setTargetScore(next);
                    if (next === 5) setAutoSwitchEnds(false);
                  }}
                >
                  <option value={5}>{lang === 'ja' ? '5点' : '5 pts'}</option>
                  <option value={11}>{lang === 'ja' ? '11点' : '11 pts'}</option>
                </select>
              </div>
            </div>

            <div className="field-group">
              <span className="field-label">{lang === 'ja' ? 'オプション' : 'Options'}</span>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span className="tag" style={{ minHeight: 34, padding: '0 12px', fontSize: '0.78rem' }}>
                  {targetScore === 5
                    ? lang === 'ja'
                      ? '5点先取'
                      : 'First to 5'
                    : lang === 'ja'
                      ? '2点差勝利'
                      : 'Win by 2'}
                </span>
                {targetScore !== 5 && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={autoSwitchEnds}
                    className={`btn btn-sm ${autoSwitchEnds ? 'btn-lime' : 'btn-secondary'}`}
                    style={{
                      borderRadius: 999,
                      minHeight: 34,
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
                    {lang === 'ja'
                      ? `エンド交代 (${Math.ceil(targetScore / 2)})`
                      : `Switch ends (${Math.ceil(targetScore / 2)})`}
                  </button>
                )}
              </div>
            </div>

            <div className="field-group">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span className="field-label">
                  {lang === 'ja'
                    ? `参加チェックイン (${checkedInIds.length}名 / 最低${minPlayers}名)`
                    : `Check-In Players (${checkedInIds.length} / min ${minPlayers})`}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() =>
                    setCheckedInIds(
                      checkedInIds.length === players.length ? [] : players.map((p) => p.id)
                    )
                  }
                >
                  {checkedInIds.length === players.length
                    ? lang === 'ja'
                      ? 'すべて解除'
                      : 'Clear All'
                    : lang === 'ja'
                      ? 'すべて選択'
                      : 'Select All'}
                </button>
              </div>
              <div className="player-chip-grid">
                {players.map((p) => {
                  const selected = checkedInIds.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`player-select-chip ${selected ? 'selected' : ''}`}
                      onClick={() => toggleCheckedIn(p.id)}
                    >
                      <span className="avatar avatar-sm" style={{ background: p.avatar_color }}>
                        {p.name
                          .split(' ')
                          .map((n) => n[0])
                          .join('')
                          .slice(0, 2)
                          .toUpperCase()}
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {p.name}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <input
                  className="input"
                  placeholder={lang === 'ja' ? 'ゲスト名を追加...' : 'Quick add guest player...'}
                  value={quickPlayerName}
                  onChange={(e) => setQuickPlayerName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleQuickAddPlayer();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleQuickAddPlayer}
                >
                  <Plus size={14} /> {lang === 'ja' ? '追加' : 'Add'}
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowCreateModal(false)}
              >
                {lang === 'ja' ? 'キャンセル' : 'Cancel'}
              </button>
              <button
                type="button"
                id="btn-confirm-create-session"
                className="btn btn-primary"
                onClick={handleCreateSession}
                disabled={busy || checkedInIds.length < minPlayers}
              >
                {lang === 'ja' ? '作成＆第1ラウンド生成' : 'Create & Generate Round 1'}
              </button>
            </div>
            </div>
          </div>
        </div>
      )}
      {/* End Session Protection Modal */}
      {endSessionTarget && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) setEndSessionTarget(null);
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={18} />
                <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>
                  {lang === 'ja' ? 'セッション終了の確認' : 'Confirm End Session'}
                </h2>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setEndSessionTarget(null)}
                disabled={busy}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.5 }}>
                {lang === 'ja' ? (
                  <>
                    <strong>{endSessionTarget.title}</strong>{' '}
                    を終了して完了済みにします。終了後は新しいラウンドを生成できなくなります。
                  </>
                ) : (
                  <>
                    Mark <strong>{endSessionTarget.title}</strong> as completed? Once ended, you
                    will no longer be able to generate new rounds in this session.
                  </>
                )}
              </p>
              {(() => {
                const pendingCount = sessionMatches.filter((m) => m.status !== 'completed').length;
                const doneCount = sessionMatches.filter((m) => m.status === 'completed').length;
                return (
                  <div
                    style={{
                      padding: '10px 12px',
                      borderRadius: 'var(--radius-sm)',
                      background:
                        pendingCount > 0 ? 'rgba(245, 158, 11, 0.14)' : 'var(--bg-subtle)',
                      border:
                        pendingCount > 0
                          ? '1px solid rgba(245, 158, 11, 0.35)'
                          : '1px solid var(--border-subtle)',
                      fontSize: '0.8rem',
                      color: pendingCount > 0 ? '#f59e0b' : 'var(--ink-secondary)',
                      fontWeight: 700,
                    }}
                  >
                    {lang === 'ja'
                      ? `完了済み: ${doneCount}件 · 未完了: ${pendingCount}件`
                      : `${doneCount} completed · ${pendingCount} incomplete match(es)`}
                  </div>
                );
              })()}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 10,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setEndSessionTarget(null)}
                  disabled={busy}
                >
                  {lang === 'ja' ? 'キャンセル' : 'Cancel'}
                </button>
                <button
                  type="button"
                  id="btn-confirm-end-session"
                  className="btn btn-lime"
                  onClick={handleEndSession}
                  disabled={busy}
                >
                  <CheckCircle2 size={15} /> {t.endSession}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Session Protection Modal */}
      {deleteTarget && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) setDeleteTarget(null);
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--danger)' }}>
                <Trash2 size={18} />
                <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800 }}>
                  {lang === 'ja' ? 'セッション削除の確認' : 'Confirm Session Deletion'}
                </h2>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setDeleteTarget(null)}
                disabled={busy}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.5 }}>
                {lang === 'ja' ? (
                  <>
                    <strong>{deleteTarget.title}</strong> を削除します。この操作は取り消せません。
                  </>
                ) : (
                  <>
                    You are about to permanently delete <strong>{deleteTarget.title}</strong>. This
                    action cannot be undone.
                  </>
                )}
              </p>
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--radius-sm)',
                  background: 'var(--danger-soft)',
                  border: '1px solid rgba(225, 29, 72, 0.25)',
                  fontSize: '0.8rem',
                  color: 'var(--danger)',
                  fontWeight: 700,
                }}
              >
                {lang === 'ja'
                  ? `含まれる試合: ${sessionMatches.length}件（完了済み: ${
                      sessionMatches.filter((m) => m.status === 'completed').length
                    }件）— 履歴からもすべて削除されます。`
                  : `Session contains ${sessionMatches.length} match(es) (${
                      sessionMatches.filter((m) => m.status === 'completed').length
                    } completed) — all will also be deleted from history.`}
              </div>
              <div className="field-group">
                <label className="field-label" htmlFor="delete-session-confirm">
                  {lang === 'ja'
                    ? '続行するには DELETE と入力してください'
                    : 'Type DELETE to confirm'}
                </label>
                <input
                  id="delete-session-confirm"
                  type="text"
                  className="input"
                  value={deleteConfirmText}
                  onChange={(e) => setDeleteConfirmText(e.target.value)}
                  placeholder="DELETE"
                  autoComplete="off"
                />
              </div>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 10,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setDeleteTarget(null)}
                  disabled={busy}
                >
                  {lang === 'ja' ? 'キャンセル' : 'Cancel'}
                </button>
                <button
                  type="button"
                  id="btn-confirm-delete-session"
                  className="btn btn-danger"
                  onClick={() => void handleConfirmDeleteSession()}
                  disabled={busy || deleteConfirmText.trim().toUpperCase() !== 'DELETE'}
                >
                  <Trash2 size={15} />{' '}
                  {lang === 'ja' ? '完全に削除する' : 'Delete Session'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Substitute Player Modal */}
      {subMatch && (
        <div
          className="modal-backdrop"
          onClick={() => {
            if (!busy) setSubMatch(null);
          }}
        >
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <h2>{lang === 'ja' ? 'プレイヤー交代' : 'Substitute Player'}</h2>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setSubMatch(null)}
                disabled={busy}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ fontSize: '0.84rem', color: 'var(--ink-secondary)' }}>
                R{subMatch.round_number} · Court {subMatch.court_number ?? 1} —{' '}
                <strong>{subMatch.team_a_name}</strong> vs <strong>{subMatch.team_b_name}</strong>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="sub-out-select">
                  {lang === 'ja' ? '交代で抜けるプレイヤー' : 'Player Subbing Out'}
                </label>
                <select
                  id="sub-out-select"
                  className="select"
                  value={subOutId}
                  onChange={(e) => setSubOutId(e.target.value)}
                >
                  {subMatch.participants.map((p) => {
                    const pl = playerMap.get(p.player_id);
                    return (
                      <option key={p.player_id} value={p.player_id}>
                        {pl?.name ?? 'Player'} (Team {p.team})
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="field-group">
                <label className="field-label" htmlFor="sub-in-select">
                  {lang === 'ja' ? '代わりに入るプレイヤー' : 'Substitute Player In'}
                </label>
                <select
                  id="sub-in-select"
                  className="select"
                  value={subInId}
                  onChange={(e) => setSubInId(e.target.value)}
                >
                  {(() => {
                    const inMatch = new Set(subMatch.participants.map((p) => p.player_id));
                    const sittingSet = new Set(sittingOutIds);
                    const sessionSet = new Set(
                      activeSession?.players.filter((sp) => sp.active).map((sp) => sp.player_id) ?? []
                    );
                    const candidates = players
                      .filter((p) => sessionSet.has(p.id) && !inMatch.has(p.id))
                      .sort((a, b) => {
                        const aSit = sittingSet.has(a.id) ? 0 : 1;
                        const bSit = sittingSet.has(b.id) ? 0 : 1;
                        if (aSit !== bSit) return aSit - bSit;
                        return a.name.localeCompare(b.name);
                      });
                    if (candidates.length === 0) {
                      return (
                        <option value="">
                          {lang === 'ja'
                            ? '交代可能なチェックイン済みプレイヤーがいません'
                            : 'No checked-in players available'}
                        </option>
                      );
                    }
                    return candidates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {sittingSet.has(p.id)
                          ? lang === 'ja'
                            ? ' (待機中)'
                            : ' (Sitting out)'
                          : lang === 'ja'
                            ? ' (他コート)'
                            : ' (On another court)'}
                      </option>
                    ));
                  })()}
                </select>
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  gap: 10,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border-subtle)',
                }}
              >
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSubMatch(null)}
                  disabled={busy}
                >
                  {lang === 'ja' ? 'キャンセル' : 'Cancel'}
                </button>
                <button
                  type="button"
                  id="btn-confirm-substitute"
                  className="btn btn-primary"
                  onClick={() => void handleConfirmSubstitute()}
                  disabled={busy || !subOutId || !subInId || subOutId === subInId}
                >
                  <Shuffle size={15} /> {lang === 'ja' ? '交代を確定' : 'Confirm Sub'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

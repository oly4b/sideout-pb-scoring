import { reconcileMatchRallies } from '../../../shared/pickleballEngine';
import type { Match, MatchParticipant, RallyEvent, Session, SessionPlayer } from '../../../shared/types';

function groupByKey<T>(items: T[], getKey: (item: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    const key = getKey(item);
    const list = grouped.get(key);
    if (list) list.push(item);
    else grouped.set(key, [item]);
  }
  return grouped;
}

/** Hydrates raw session rows with their ordered `SessionPlayer` and `Match` collections. */
export function hydrateSessions(
  sessionRows: Array<Omit<Session, 'players' | 'matches'>>,
  sessionPlayers: SessionPlayer[],
  matches: Match[]
): Session[] {
  const playersBySession = groupByKey(sessionPlayers, (sp) => sp.session_id);
  const matchesBySession = groupByKey(
    matches.filter((m): m is Match & { session_id: string } => Boolean(m.session_id)),
    (m) => m.session_id
  );
  return sessionRows.map((s) => ({
    ...s,
    players: playersBySession.get(s.id) ?? [],
    matches: matchesBySession.get(s.id) ?? [],
  }));
}

/** Hydrates raw match rows with their `MatchParticipant` and `RallyEvent` collections. */
export function hydrateMatches(
  matchRows: Array<Omit<Match, 'participants' | 'rallies'>>,
  participants: MatchParticipant[],
  rallies: RallyEvent[],
  playerId?: string
): Match[] {
  const partsByMatch = groupByKey(participants, (p) => p.match_id);
  const ralliesByMatch = groupByKey(rallies, (r) => r.match_id);
  const hydrated = matchRows.map((m) => {
    const rawRallies = ralliesByMatch.get(m.id) ?? [];
    return {
      ...m,
      participants: partsByMatch.get(m.id) ?? [],
      rallies: reconcileMatchRallies({ rallies: rawRallies, live_state: m.live_state }),
    };
  });
  if (!playerId) return hydrated;
  return hydrated.filter((m) => m.participants.some((p) => p.player_id === playerId));
}

import { getEffectiveTargetScore } from '../../../shared/pickleballEngine';
import type { Match } from '../../../shared/types';
import type { Lang } from '../../lib/i18n';

/** Renders an SVG rally-by-rally score progression chart scaled to the match target score. */
export function ScoreProgressionChart({ match, lang }: { match: Match; lang: Lang }) {
  const rallies = match.rallies ?? [];
  if (rallies.length === 0) {
    return (
      <div
        style={{
          padding: '20px 12px',
          textAlign: 'center',
          fontSize: '0.84rem',
          color: 'var(--ink-muted)',
          background: 'var(--bg-subtle)',
          borderRadius: 'var(--radius-sm)',
        }}
      >
        {lang === 'ja'
          ? 'クイックスコアで記録されたため、ラリーごとの推移はありません。'
          : 'Recorded via Quick Score — rally-by-rally timeline not available.'}
      </div>
    );
  }

  const width = 500;
  const height = 160;
  const padX = 28;
  const padY = 16;
  const effectiveTarget = getEffectiveTargetScore(match);
  const maxScore = Math.max(effectiveTarget, match.team_a_score, match.team_b_score, 5);
  const yTicks =
    maxScore <= 5 ? [0, 1, 2, 3, 4, 5] : [0, Math.round(maxScore / 2), maxScore];

  const pointsA = [{ seq: 0, score: 0 }, ...rallies.map((r) => ({ seq: r.seq, score: r.team_a_score }))];
  const pointsB = [{ seq: 0, score: 0 }, ...rallies.map((r) => ({ seq: r.seq, score: r.team_b_score }))];
  const totalSeq = Math.max(1, rallies.length);

  const toX = (seq: number) => padX + (seq / totalSeq) * (width - padX * 2);
  const toY = (score: number) => height - padY - (score / maxScore) * (height - padY * 2);

  const pathA = pointsA
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(p.seq).toFixed(1)} ${toY(p.score).toFixed(1)}`)
    .join(' ');
  const pathB = pointsB
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${toX(p.seq).toFixed(1)} ${toY(p.score).toFixed(1)}`)
    .join(' ');

  return (
    <div className="chart-container">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        style={{ width: '100%', height: 'auto', display: 'block' }}
        role="img"
        aria-label="Score progression chart"
      >
        {yTicks.map((tick) => (
          <g key={tick}>
            <line
              x1={padX}
              y1={toY(tick)}
              x2={width - padX}
              y2={toY(tick)}
              stroke="var(--border-subtle)"
              strokeDasharray="3 3"
            />
            <text
              x={padX - 6}
              y={toY(tick) + 3}
              fontSize="10"
              textAnchor="end"
              fill="var(--ink-muted)"
            >
              {tick}
            </text>
          </g>
        ))}

        <path d={pathA} fill="none" stroke="var(--team-a)" strokeWidth="2.8" strokeLinejoin="round" />
        <path d={pathB} fill="none" stroke="var(--team-b)" strokeWidth="2.8" strokeLinejoin="round" />
      </svg>
      <div
        style={{
          display: 'flex',
          justifyContent: 'center',
          gap: 18,
          fontSize: '0.78rem',
          fontWeight: 700,
          marginTop: 6,
        }}
      >
        <span style={{ color: 'var(--team-a)' }}>● {match.team_a_name}</span>
        <span style={{ color: 'var(--team-b)' }}>● {match.team_b_name}</span>
      </div>
    </div>
  );
}

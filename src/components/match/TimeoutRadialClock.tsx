import { Undo2, X } from 'lucide-react';
import type { TeamId } from '../../../shared/types';
import type { Lang } from '../../lib/i18n';

export interface ActiveTimeoutState {
  team: TeamId;
  totalSec: number;
  remainingSec: number;
}

interface TimeoutRadialClockProps {
  timeout: ActiveTimeoutState;
  lang: Lang;
  variant?: 'card' | 'tile';
  onUndo: () => void;
  onEnd: () => void;
}

const RADIUS = 50;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export function TimeoutRadialClock({
  timeout,
  lang,
  variant = 'card',
  onUndo,
  onEnd,
}: TimeoutRadialClockProps) {
  const isJa = lang === 'ja';
  const { team, totalSec, remainingSec } = timeout;
  const progress = totalSec > 0 ? Math.max(0, Math.min(1, remainingSec / totalSec)) : 0;
  const dashOffset = CIRCUMFERENCE * (1 - progress);

  const ringColor =
    remainingSec === 0
      ? '#ef4444'
      : remainingSec <= 10
        ? '#f59e0b'
        : team === 'A'
          ? '#22c55e'
          : '#fb7185';

  return (
    <div
      className={`timeout-radial-clock is-${variant} ${remainingSec === 0 ? 'is-expired' : ''}`}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
      role="timer"
      aria-live="polite"
      aria-label={isJa ? `タイムアウト残り${remainingSec}秒` : `Timeout ${remainingSec}s remaining`}
    >
      <div className="timeout-radial-ring-wrap">
        <svg className="timeout-radial-svg" viewBox="0 0 120 120" aria-hidden="true">
          <circle
            className="timeout-radial-track"
            cx="60"
            cy="60"
            r={RADIUS}
            fill="none"
            strokeWidth="8"
          />
          <circle
            className="timeout-radial-progress"
            cx="60"
            cy="60"
            r={RADIUS}
            fill="none"
            stroke={ringColor}
            strokeWidth="8"
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 60 60)"
          />
        </svg>
        <div className="timeout-radial-center">
          <span className="timeout-radial-sec">{remainingSec}</span>
          <span className="timeout-radial-unit">
            {remainingSec === 0 ? (isJa ? '終了' : 'TIME') : 'SEC'}
          </span>
        </div>
      </div>

      <div className="timeout-radial-actions">
        <button
          type="button"
          className="timeout-radial-btn is-undo"
          onClick={(e) => {
            e.stopPropagation();
            onUndo();
          }}
          title={isJa ? 'タイムアウトを取り消す' : 'Undo timeout'}
          aria-label={isJa ? 'タイムアウトを取り消す' : 'Undo timeout'}
        >
          <Undo2 size={variant === 'tile' ? 18 : 13} />
          <span>{isJa ? '取消' : 'Undo'}</span>
        </button>
        <button
          type="button"
          className="timeout-radial-btn is-end"
          onClick={(e) => {
            e.stopPropagation();
            onEnd();
          }}
          title={isJa ? 'タイムアウト終了' : 'End timeout'}
          aria-label={isJa ? 'タイムアウト終了' : 'End timeout'}
        >
          <X size={variant === 'tile' ? 18 : 13} />
          <span>{isJa ? '終了' : 'End'}</span>
        </button>
      </div>
    </div>
  );
}

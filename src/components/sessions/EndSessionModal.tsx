import { CheckCircle2, X } from 'lucide-react';
import type { Match, Session } from '../../../shared/types';
import type { Lang } from '../../lib/i18n';

interface EndSessionModalProps {
  session: Session;
  matches: Match[];
  lang: Lang;
  busy: boolean;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}

/** Confirmation modal protecting against accidental End Session clicks. */
export function EndSessionModal({
  session,
  matches,
  lang,
  busy,
  confirmLabel,
  onConfirm,
  onClose,
}: EndSessionModalProps) {
  const pendingCount = matches.filter((m) => m.status !== 'completed').length;
  const doneCount = matches.filter((m) => m.status === 'completed').length;

  return (
    <div
      className="modal-backdrop"
      onClick={() => {
        if (!busy) onClose();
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
            onClick={onClose}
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
                <strong>{session.title}</strong>{' '}
                を終了して完了済みにします。終了後は新しいラウンドを生成できなくなります。
              </>
            ) : (
              <>
                Mark <strong>{session.title}</strong> as completed? Once ended, you will no longer
                be able to generate new rounds in this session.
              </>
            )}
          </p>
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-sm)',
              background: pendingCount > 0 ? 'rgba(245, 158, 11, 0.14)' : 'var(--bg-subtle)',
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
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: 10,
              paddingTop: 8,
              borderTop: '1px solid var(--border-subtle)',
            }}
          >
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
              {lang === 'ja' ? 'キャンセル' : 'Cancel'}
            </button>
            <button
              type="button"
              id="btn-confirm-end-session"
              className="btn btn-lime"
              onClick={onConfirm}
              disabled={busy}
            >
              <CheckCircle2 size={15} /> {confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

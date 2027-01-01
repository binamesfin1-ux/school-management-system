import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import Icon from '../Icon';
import ExamActionButton from '../ExamActionButton';
import {
  scheduleStatus, scheduleDurationMinutes, formatDuration,
  timeRangeLabel, formatScheduleDate, startCountdown
} from './timetableUtils';

// The detail view for one scheduled paper. It only ever shows scheduling
// information the coordinator published for the student's own grade, plus an
// action when the paper is also an online exam the student is eligible to act
// on. Nothing teacher-only is reachable through here.
export default function ScheduleDrawer({ row, now, conflictTitles = [], matchedItem, section, onClose }) {
  const closeRef = useRef(null);
  const panelRef = useRef(null);

  useEffect(() => {
    if (!row) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose?.();
      if (e.key === 'Tab' && panelRef.current) {
        const focusable = panelRef.current.querySelectorAll(
          'a[href], button:not([disabled]), select, input, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [row, onClose]);

  if (!row) return null;

  const status = scheduleStatus(row, now);
  const duration = scheduleDurationMinutes(row);
  const countdown = startCountdown(row, now);
  const portion = [row.portionStart, row.portionEnd].filter(Boolean).join(' – ');
  const exam = matchedItem?.exam;

  return createPortal(
    <div className="exam-drawer-overlay" onClick={onClose}>
      <aside
        className="exam-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={`${row.title} details`}
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="exam-drawer-head">
          <div style={{ minWidth: 0 }}>
            <div className="exam-drawer-eyebrow">Scheduled examination</div>
            <div className="exam-drawer-title">{row.title}</div>
            <div className="exam-drawer-sub">
              {row.subject || 'General'}
              {row.gradeLevel ? ` · Grade ${row.gradeLevel}` : ''}
              {section ? ` · Section ${section}` : ''}
            </div>
            <div style={{ marginTop: 9 }}>
              <span className={`exam-status-tag ${status.tone}`}>{status.label}</span>
            </div>
          </div>
          <button ref={closeRef} type="button" className="exam-drawer-close" onClick={onClose} aria-label="Close details">
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="exam-drawer-body">
          <section>
            <div className="exam-drawer-section-title">Schedule</div>
            <dl className="exam-drawer-schedule">
              <div className="exam-drawer-field">
                <dt>Date</dt>
                <dd>{formatScheduleDate(row)}</dd>
              </div>
              <div className="exam-drawer-field">
                <dt>Time</dt>
                <dd>{timeRangeLabel(row)}</dd>
              </div>
              {duration && (
                <div className="exam-drawer-field">
                  <dt>Slot length</dt>
                  <dd>{formatDuration(duration)}</dd>
                </div>
              )}
              {row.room && (
                <div className="exam-drawer-field">
                  <dt>Venue</dt>
                  <dd>{row.room}</dd>
                </div>
              )}
            </dl>
            {countdown && (
              <div className="exam-drawer-countdown" style={{ marginTop: 10 }}>
                <Icon name="clock" size={14} /> {countdown}
              </div>
            )}
          </section>

          {portion && (
            <section>
              <div className="exam-drawer-section-title">Portion</div>
              <div className="exam-drawer-note">{portion}</div>
            </section>
          )}

          {row.notes && (
            <section>
              <div className="exam-drawer-section-title">Instructions</div>
              <div className="exam-drawer-note">{row.notes}</div>
            </section>
          )}

          {exam && (
            <section>
              <div className="exam-drawer-section-title">Online paper</div>
              <dl className="exam-drawer-grid">
                {exam.durationMinutes ? (
                  <div className="exam-drawer-field">
                    <dt>Attempt duration</dt>
                    <dd>{formatDuration(exam.durationMinutes)}</dd>
                  </div>
                ) : null}
                {exam.maxMarks ? (
                  <div className="exam-drawer-field">
                    <dt>Maximum marks</dt>
                    <dd>{exam.maxMarks}</dd>
                  </div>
                ) : null}
                {matchedItem?.questionCount ? (
                  <div className="exam-drawer-field">
                    <dt>Questions</dt>
                    <dd>{matchedItem.questionCount}</dd>
                  </div>
                ) : null}
              </dl>
            </section>
          )}

          {conflictTitles.length > 0 && (
            <div className="exam-conflict-note">
              <Icon name="alertTriangle" size={16} />
              <span>
                <strong>Schedule overlap detected.</strong> This paper overlaps with{' '}
                {conflictTitles.join(', ')}. The school sets the schedule — please contact the
                academic office if the timing needs clarifying.
              </span>
            </div>
          )}

          {!row.startTime && !row.endTime && (
            <div className="exam-drawer-note">
              A time has not been published for this paper yet. It will show here once the
              academic office sets it.
            </div>
          )}

          <div className="exam-drawer-actions">
            {matchedItem ? (
              <ExamActionButton item={matchedItem} now={now} />
            ) : (
              <button type="button" className="btn btn-outline" onClick={onClose}>Close</button>
            )}
          </div>
        </div>
      </aside>
    </div>,
    document.body
  );
}

import { useEffect, useState } from 'react';
import Icon from '../../../components/Icon';
import Modal from '../../../components/ui/Modal';
import api from '../../../api';
import {
  statusMeta, formatDateTime, formatShortDate
} from '../../../components/attendance/attendanceUtils';

export const TEACHER_STATUSES = ['present', 'absent', 'late', 'excused'];

const REPORTING_META = {
  submitted: { label: 'Submitted', tone: 'green' },
  partial: { label: 'Incomplete', tone: 'amber' },
  missing: { label: 'Not submitted', tone: 'red' },
  no_students: { label: 'No students', tone: 'muted' }
};

export function reportingMeta(status) {
  return REPORTING_META[status] || REPORTING_META.missing;
}

export function StatusPill({ status, label, tone, icon }) {
  const meta = label ? { label, tone: tone || 'gray', icon } : statusMeta(status);
  return (
    <span className={`attw-chip attw-chip-${meta.tone || 'gray'}`}>
      {meta.icon && <Icon name={meta.icon} size={12} />}
      {meta.label}
    </span>
  );
}

export function ReportingPill({ status }) {
  const meta = reportingMeta(status);
  return <span className={`attw-chip attw-chip-${meta.tone}`}>{meta.label}</span>;
}

export function NotificationPill({ notification }) {
  const status = notification?.status || 'pending';
  const meta = status === 'sent'
    ? { label: 'Queued', tone: 'blue', icon: 'send' }
    : status === 'failed'
      ? { label: 'Delivery failed', tone: 'red', icon: 'alert' }
      : { label: 'Not sent', tone: 'amber', icon: 'clock' };
  return (
    <span className={`attw-chip attw-chip-${meta.tone}`} title={notification?.detail || ''}>
      <Icon name={meta.icon} size={12} />
      {meta.label}
    </span>
  );
}

export function StatCard({ icon, label, value, detail, tone = 'blue', loading = false }) {
  return (
    <div className={`attw-stat attw-stat-${tone}`}>
      <div className="attw-stat-top">
        <span className="attw-stat-label">{label}</span>
        <span className="attw-stat-icon"><Icon name={icon} size={17} /></span>
      </div>
      {loading ? (
        <span className="attw-skeleton attw-skeleton-value" />
      ) : (
        <div className="attw-stat-value">{value}</div>
      )}
      {detail && <div className="attw-stat-detail">{detail}</div>}
    </div>
  );
}

export function EmptyState({ icon = 'inbox', title, hint, action }) {
  return (
    <div className="attw-empty">
      <span className="attw-empty-icon"><Icon name={icon} size={30} /></span>
      <div className="attw-empty-title">{title}</div>
      {hint && <div className="attw-empty-hint">{hint}</div>}
      {action}
    </div>
  );
}

export function InlineAlert({ tone = 'info', icon, children }) {
  return (
    <div className={`attw-alert attw-alert-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={icon || (tone === 'error' ? 'alert' : tone === 'success' ? 'checkCircle' : 'info')} size={16} />
      <div>{children}</div>
    </div>
  );
}

export function OverviewSkeleton() {
  return (
    <div className="attw-skeleton-wrap" aria-label="Loading attendance overview" aria-busy="true">
      <div className="attw-stats">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} className="attw-stat attw-stat-skeleton">
            <span className="attw-skeleton attw-skeleton-label" />
            <span className="attw-skeleton attw-skeleton-value" />
            <span className="attw-skeleton attw-skeleton-detail" />
          </div>
        ))}
      </div>
      <div className="attw-grid-2">
        <div className="attw-panel attw-panel-skeleton">
          <span className="attw-skeleton attw-skeleton-title" />
          <span className="attw-skeleton attw-skeleton-chart" />
        </div>
        <div className="attw-panel attw-panel-skeleton">
          <span className="attw-skeleton attw-skeleton-title" />
          <span className="attw-skeleton attw-skeleton-chart" />
        </div>
      </div>
    </div>
  );
}

export function PanelSkeleton({ rows = 5 }) {
  return (
    <div className="attw-panel" aria-busy="true" aria-label="Loading">
      <span className="attw-skeleton attw-skeleton-title" />
      {Array.from({ length: rows }, (_, index) => (
        <span key={index} className="attw-skeleton attw-skeleton-row" />
      ))}
    </div>
  );
}

export function pct(value) {
  return value == null ? '—' : `${value}%`;
}

export function shortDate(value) {
  return formatShortDate(value);
}

export function dateTime(value) {
  return formatDateTime(value) || '—';
}

export function initials(firstName, lastName) {
  return `${String(firstName || '').charAt(0)}${String(lastName || '').charAt(0)}`.toUpperCase() || '?';
}

/**
 * Student history is shared by the class inspector, the family follow-up drawer
 * and the teacher register. It reads the same attendance rows the rest of the
 * workspace shows and includes family replies only for roles the server allows.
 */
export function StudentHistoryModal({ studentId, studentName, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!studentId) return undefined;
    let live = true;
    setLoading(true);
    setError('');
    const to = new Date();
    const from = new Date(to.getFullYear(), to.getMonth(), to.getDate() - 59);
    const ymd = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    api.get(`/attendance/student/${encodeURIComponent(studentId)}/history`, {
      params: { from: ymd(from), to: ymd(to) }
    })
      .then((res) => { if (live) setData(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.error || 'Could not load attendance history.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [studentId]);

  const summary = (data?.records || []).reduce((acc, row) => {
    acc[row.status] = (acc[row.status] || 0) + 1;
    return acc;
  }, {});

  return (
    <Modal open title={`Attendance history — ${studentName || studentId}`} onClose={onClose} maxWidth={860}>
      {loading ? <PanelSkeleton rows={6} /> : error ? (
        <InlineAlert tone="error">{error}</InlineAlert>
      ) : (
        <div className="attw-history">
          <div className="attw-history-meta">
            <span>{data?.student?.name}</span>
            <span className="attw-dot" />
            <span>Grade {data?.student?.grade}{data?.student?.section ? ` · ${data.student.section}` : ''}</span>
            <span className="attw-dot" />
            <span>Last 60 days</span>
          </div>
          <div className="attw-history-summary">
            {['present', 'absent', 'late', 'excused', 'granted_leave', 'approved_absence'].map((status) => (
              summary[status] ? (
                <span key={status} className="attw-history-count">
                  <StatusPill status={status} />
                  <strong>{summary[status]}</strong>
                </span>
              ) : null
            ))}
          </div>

          <div className="attw-panel attw-panel-flat">
            <div className="attw-panel-head">
              <div>
                <div className="attw-panel-title">Daily register</div>
                <div className="attw-panel-sub">Only recorded days are shown. An unrecorded day is not an absence.</div>
              </div>
            </div>
            {(data?.records || []).length === 0 ? (
              <EmptyState icon="calendar" title="No attendance recorded in this period" hint="Try a wider period from the class inspector." />
            ) : (
              <div className="attw-table-wrap">
                <table className="attw-table">
                  <thead>
                    <tr><th>Date</th><th>Status</th><th>Reason</th><th>Classification</th><th>Last change</th></tr>
                  </thead>
                  <tbody>
                    {data.records.map((row) => (
                      <tr key={row.date}>
                        <td>{shortDate(row.date)}</td>
                        <td><StatusPill status={row.status} /></td>
                        <td>{row.reason || <span className="text-muted">—</span>}</td>
                        <td>{row.classification || <span className="text-muted">—</span>}</td>
                        <td className="attw-nowrap">{dateTime(row.updatedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="attw-panel attw-panel-flat">
            <div className="attw-panel-head">
              <div>
                <div className="attw-panel-title">Family responses</div>
                <div className="attw-panel-sub">A reply is not the same as an approved leave or an excused absence.</div>
              </div>
            </div>
            {(data?.notices || []).length === 0 ? (
              <EmptyState icon="chat" title="No family alerts in this period" hint="Alerts are raised when the register marks a student absent or late." />
            ) : (
              <div className="attw-history-notices">
                {data.notices.map((notice) => (
                  <div key={notice._id} className="attw-history-notice">
                    <div className="attw-history-notice-head">
                      <StatusPill status={notice.status} />
                      <strong>{shortDate(notice.date)}</strong>
                      {notice.resolvedAt && <span className="attw-chip attw-chip-muted">Resolved by correction</span>}
                      <span className="attw-spacer" />
                      {notice.acknowledged
                        ? <span className="attw-chip attw-chip-green">Family replied</span>
                        : notice.resolvedAt
                          ? <span className="attw-chip attw-chip-muted">Resolved before reply</span>
                          : <span className="attw-chip attw-chip-amber">Awaiting reply</span>}
                    </div>
                    {notice.parentReason ? <p className="attw-quote">“{notice.parentReason}”</p> : null}
                    <div className="attw-history-notice-meta">
                      {notice.acknowledgedAt
                        ? <span>Replied {dateTime(notice.acknowledgedAt)}</span>
                        : <span>{notice.resolvedAt ? 'No family reply before correction' : 'No family reply yet'}</span>}
                      <span className="attw-dot" />
                      <NotificationPill notification={notice.notification} />
                    </div>
                    {notice.followUps?.length ? (
                      <ul className="attw-timeline">
                        {notice.followUps.map((entry, index) => (
                          <li key={`${entry.at}-${index}`}>
                            <span className="attw-timeline-dot" />
                            <div>
                              <strong>{entry.byName || 'Office follow-up'}</strong>
                              <span className="attw-timeline-time">{dateTime(entry.at)}</span>
                              <p>{entry.note}</p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

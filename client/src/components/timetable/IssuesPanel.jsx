import Icon from '../Icon';
import { dayName, formatTimeRange } from './timetableUtils';

const SEVERITY = {
  error: { label: 'Critical', icon: 'alertCircle', tone: 'error' },
  warning: { label: 'Warning', icon: 'alertTriangle', tone: 'warning' },
  info: { label: 'Note', icon: 'info', tone: 'info' }
};

function IssueCard({ issue, onOpen }) {
  const meta = SEVERITY[issue.severity] || SEVERITY.info;
  return (
    <article className={`tt-issue-card is-${meta.tone}`}>
      <div className="tt-issue-icon" aria-hidden="true"><Icon name={meta.icon} size={17} /></div>
      <div className="tt-issue-body">
        <div className="tt-issue-heading">
          <span className={`tt-severity is-${meta.tone}`}>{meta.label}</span>
          <strong>{issue.title}</strong>
        </div>
        <p>{issue.detail}</p>
        <div className="tt-issue-meta">
          {issue.day && <span><Icon name="calendar" size={12} />{dayName(issue.day)}{issue.period ? ` · Period ${issue.period}` : ''}</span>}
          {issue.startTime && <span><Icon name="clock" size={12} />{formatTimeRange(issue.startTime, issue.endTime)}</span>}
          {issue.classLabels?.length > 0 && <span><Icon name="users" size={12} />{issue.classLabels.join(' / ')}</span>}
          {issue.teacherName && <span><Icon name="user" size={12} />{issue.teacherName}</span>}
          {issue.room && <span><Icon name="building" size={12} />{issue.room}</span>}
        </div>
        <div className="tt-issue-action">
          <span>{issue.action}</span>
          {issue.entryId && onOpen && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => onOpen(issue)}>
              <Icon name="edit" size={13} /> Open lesson
            </button>
          )}
          {!issue.entryId && issue.type === 'empty_periods' && onOpen && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => onOpen(issue)}>
              <Icon name="grid" size={13} /> Open grid
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

export default function IssuesPanel({ issues = [], onOpenIssue, onOpenGrid }) {
  const counts = {
    error: issues.filter((issue) => issue.severity === 'error').length,
    warning: issues.filter((issue) => issue.severity === 'warning').length,
    info: issues.filter((issue) => issue.severity === 'info').length
  };

  if (!issues.length) {
    return (
      <div className="tt-issues-empty">
        <span className="tt-issues-empty-icon"><Icon name="checkCircle" size={28} /></span>
        <strong>No schedule issues found</strong>
        <p>Teacher, room and class conflicts will appear here as soon as they are detected.</p>
      </div>
    );
  }

  return (
    <div className="tt-issues-panel">
      <div className="tt-issues-summary">
        <div className="tt-issues-summary-copy">
          <span className="tt-eyebrow">Schedule issues</span>
          <strong>{issues.length} item{issues.length === 1 ? '' : 's'} need{issues.length === 1 ? 's' : ''} review</strong>
          <p>Critical issues block publishing. Warnings and notes are advisory but should be resolved deliberately.</p>
        </div>
        <div className="tt-issues-counts">
          {Object.entries(counts).map(([severity, count]) => (
            <span key={severity} className={`tt-count-pill is-${severity}`}>
              <strong>{count}</strong>{SEVERITY[severity].label}
            </span>
          ))}
        </div>
      </div>
      <div className="tt-issues-list">
        {issues.map((issue) => (
          <IssueCard
            key={issue.id}
            issue={issue}
            onOpen={(row) => {
              if (row.entryId && onOpenIssue) onOpenIssue(row);
              else if (onOpenGrid) onOpenGrid(row);
            }}
          />
        ))}
      </div>
    </div>
  );
}

import { useState } from 'react';
import { assetUrl } from '../../api';
import Icon from '../Icon';
import {
  formatAverage, formatShortDate, fullName, initialsFor, studentIdOf
} from './studentUtils';

/**
 * Small, shared presentation pieces for the student roster. They deliberately
 * contain no data fetching or permission decisions: the page owns those. Every
 * value rendered here comes from the student document the API returned, so a
 * missing average, rank or stream stays visibly missing instead of becoming a
 * zero or an invented label.
 */

export function StudentAvatar({ student, size = 40, className = '' }) {
  const [failed, setFailed] = useState(false);
  const source = student?.profileImage ? assetUrl(student.profileImage) : '';
  const style = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.34)) };

  if (source && !failed) {
    return (
      <span className={`sp-avatar sp-avatar-photo ${className}`} style={style}>
        <img
          src={source}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
        />
      </span>
    );
  }

  return (
    <span className={`sp-avatar ${className}`} style={style} aria-hidden="true">
      {initialsFor(student)}
    </span>
  );
}

export function StudentIdentity({ student, onOpen, size = 40 }) {
  const name = fullName(student);
  const id = studentIdOf(student);
  const admissionDate = formatShortDate(student?.admissionDate);
  const secondary = admissionDate
    ? `Admitted ${admissionDate}`
    : student?.academicYear
      ? `Academic year ${student.academicYear}`
      : id;

  return (
    <button
      type="button"
      className="sp-identity"
      onClick={() => onOpen && onOpen(student)}
      aria-label={`Open quick view for ${name}`}
    >
      <StudentAvatar student={student} size={size} />
      <span className="sp-identity-copy">
        <span className="sp-identity-name">{name}</span>
        <span className="sp-identity-meta">{secondary}</span>
      </span>
    </button>
  );
}

export function GradeSection({ grade, section, onGrade, onSection }) {
  return (
    <span className="sp-placement">
      {onGrade ? (
        <button type="button" className="sp-inline-link" onClick={onGrade} title={`Filter by Grade ${grade}`}>
          Grade {grade ?? '—'}
        </button>
      ) : (
        <span>Grade {grade ?? '—'}</span>
      )}
      {onSection ? (
        <button type="button" className="sp-inline-link" onClick={onSection} title={`Filter by Section ${section}`}>
          Section {section || '—'}
        </button>
      ) : (
        <span>Section {section || '—'}</span>
      )}
    </span>
  );
}

export function PerformanceMeter({ avg, compact = false }) {
  if (avg === null || avg === undefined || avg === '') {
    return (
      <span className="sp-no-marks" title="No complete mark set has been recorded for this student yet.">
        No marks yet
      </span>
    );
  }

  const value = Math.max(0, Math.min(100, Number(avg)));
  return (
    <span className={`sp-performance${compact ? ' sp-performance-compact' : ''}`}>
      <span className="sp-performance-top">
        <strong>{formatAverage(value)}</strong>
        <span className="sp-performance-scale">/100</span>
      </span>
      <span
        className="sp-meter"
        role="img"
        aria-label={`Average ${formatAverage(value)} out of 100`}
      >
        <span className="sp-meter-fill" style={{ width: `${value}%` }} />
      </span>
    </span>
  );
}

const RISK_STYLES = {
  Safe: { className: 'safe', label: 'Safe' },
  Watch: { className: 'watch', label: 'Watch' },
  'High Risk': { className: 'high', label: 'High risk' },
  Critical: { className: 'critical', label: 'Critical' }
};

export function RiskBadge({ riskLevel }) {
  const entry = RISK_STYLES[riskLevel];
  if (!entry) {
    return <span className="sp-badge sp-badge-neutral">Not assessed</span>;
  }
  return (
    <span
      className={`sp-badge sp-risk-${entry.className}`}
      title="Behaviour and risk classification recorded by the school. It is not an academic prediction."
    >
      <span className="sp-badge-dot" aria-hidden="true" />
      {entry.label}
    </span>
  );
}

const STATUS_STYLES = {
  active: { className: 'active', label: 'Active' },
  suspended: { className: 'suspended', label: 'Suspended' },
  graduated: { className: 'graduated', label: 'Graduated' },
  transferred: { className: 'transferred', label: 'Transferred' },
  withdrawn: { className: 'withdrawn', label: 'Withdrawn' },
  inactive: { className: 'inactive', label: 'Inactive' }
};

export function StatusBadge({ status, isSuspended }) {
  const key = isSuspended ? 'suspended' : String(status || 'active').toLowerCase();
  const entry = STATUS_STYLES[key] || { className: 'inactive', label: key };
  return (
    <span className={`sp-badge sp-status-${entry.className}`}>
      <span className="sp-badge-dot" aria-hidden="true" />
      {entry.label}
    </span>
  );
}

export function RankValue({ rank, compact = false }) {
  if (rank === null || rank === undefined || rank === '') {
    return (
      <span
        className="sp-rank sp-rank-none"
        title="A rank appears once every subject has a recorded mark for this student."
      >
        —
      </span>
    );
  }
  const numeric = Number(rank);
  return (
    <span className={`sp-rank${numeric <= 3 ? ' sp-rank-top' : ''}${compact ? ' sp-rank-compact' : ''}`}>
      {numeric <= 3 && <Icon name="trophy" size={compact ? 12 : 13} />}
      <span>#{rank}</span>
    </span>
  );
}

export function StreamValue({ stream }) {
  if (!stream) {
    return <span className="sp-unassigned">Not assigned</span>;
  }
  return <span className="sp-stream">{stream}</span>;
}

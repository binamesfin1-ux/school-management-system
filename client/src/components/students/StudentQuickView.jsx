import { Link } from 'react-router-dom';
import Modal from '../ui/Modal';
import Icon from '../Icon';
import {
  PerformanceMeter, RankValue, RiskBadge, StatusBadge, StreamValue,
  StudentAvatar
} from './StudentVisuals';
import { formatShortDate, fullName, studentIdOf } from './studentUtils';

/**
 * A side drawer for the roster. It opens from the row a director is already
 * looking at and uses the record already returned by the roster endpoint, so no
 * extra request is made until a real action (marks, behaviour, edit) is chosen.
 * Only admission and placement facts are shown here; contact, medical and
 * password data stay out of the directory.
 */
export default function StudentQuickView({
  student, metric, base, canEdit, canViewMarks, canDiscipline, onClose, onCopyId
}) {
  if (!student) return null;

  const id = studentIdOf(student);
  const name = fullName(student);
  const rank = metric ? metric.rank : null;
  const avg = metric ? metric.avg : null;
  const admitted = formatShortDate(student.admissionDate);

  return (
    <Modal
      open
      onClose={onClose}
      title="Student profile"
      placement="right"
      maxWidth={470}
      footer={(
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>Close</button>
          {canDiscipline && (
            <Link className="btn btn-outline btn-sm" to={`${base}/behavior?studentId=${student._id}`} onClick={onClose}>
              Behaviour
            </Link>
          )}
          {canViewMarks && (
            <Link className="btn btn-outline btn-sm" to={`${base}/student-marks/${student._id}`} onClick={onClose}>
              Academic record
            </Link>
          )}
          {canEdit && (
            <Link className="btn btn-primary btn-sm" to={`${base}/student-edit/${student._id}`} onClick={onClose}>
              <Icon name="edit" size={14} /> Edit student
            </Link>
          )}
        </>
      )}
    >
      <div className="sqv">
        <div className="sqv-identity">
          <StudentAvatar student={student} size={64} />
          <div className="sqv-identity-copy">
            <h2>{name}</h2>
            <div className="sqv-id-row">
              <span className="sqv-id">{id}</span>
              <button
                type="button"
                className="sqv-copy"
                onClick={() => onCopyId && onCopyId(student)}
                aria-label={`Copy student ID ${id}`}
                title="Copy student ID"
              >
                <Icon name="copy" size={13} />
              </button>
            </div>
            <div className="sqv-badges">
              <StatusBadge status={student.status} isSuspended={student.isSuspended} />
              <RiskBadge riskLevel={student.riskLevel} />
            </div>
          </div>
        </div>

        <section className="sqv-section" aria-label="Academic placement">
          <h3>Academic placement</h3>
          <dl className="sqv-grid">
            <div><dt>Grade</dt><dd>{student.grade ?? '—'}</dd></div>
            <div><dt>Section</dt><dd>{student.section || '—'}</dd></div>
            <div><dt>Stream</dt><dd><StreamValue stream={student.stream} /></dd></div>
            <div><dt>Academic year</dt><dd>{student.academicYear || 'Not recorded'}</dd></div>
          </dl>
        </section>

        <section className="sqv-section" aria-label="Academic performance">
          <h3>Academic performance</h3>
          <div className="sqv-performance">
            <div className="sqv-performance-cell">
              <span className="sqv-label">Average</span>
              {canViewMarks ? <PerformanceMeter avg={avg} /> : <span className="sp-restricted">Not available</span>}
            </div>
            <div className="sqv-performance-cell">
              <span className="sqv-label">Class rank</span>
              {canViewMarks ? <RankValue rank={rank} /> : <span className="sp-restricted">Not available</span>}
              <span className="sqv-hint">
                {!canViewMarks
                  ? 'Academic results are not part of this workspace'
                  : rank == null
                    ? 'Not ranked yet'
                    : `Within Grade ${student.grade ?? '—'} · Section ${student.section || '—'}`}
              </span>
            </div>
          </div>
          <p className="sqv-note">
            {!canViewMarks
              ? 'The registrar workspace does not include academic marks or ranks.'
              : avg == null
                ? 'No complete set of subject marks has been recorded, so there is no average or rank to show.'
                : 'Averages and ranks use the school\'s existing subject and marking rules. Missing marks are not treated as zero.'}
          </p>
        </section>

        <section className="sqv-section" aria-label="Administrative information">
          <h3>Enrollment details</h3>
          <dl className="sqv-grid">
            <div><dt>Admission date</dt><dd>{admitted || 'Not recorded'}</dd></div>
            <div><dt>Admitted grade</dt><dd>{student.admittedGrade ?? 'Not recorded'}</dd></div>
            <div><dt>Student ID</dt><dd className="sqv-mono">{id}</dd></div>
            <div><dt>Academic year</dt><dd>{student.academicYear || 'Not recorded'}</dd></div>
          </dl>
          {student.isSuspended && (
            <p className="sqv-warning">
              <Icon name="alertTriangle" size={14} />
              This student is suspended{student.suspensionReason ? `: ${student.suspensionReason}` : '.'}
            </p>
          )}
        </section>
      </div>
    </Modal>
  );
}

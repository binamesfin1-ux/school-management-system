import Icon from '../Icon';
import {
  actionFor,
  deadlineInfo,
  formatDateTime,
  formatFileSize,
  formatShortDate,
  isLateSubmission,
  scorePercent,
  submissionState
} from '../../pages/student/assignmentUtils';

export default function AssignmentCard({ assignment, now, onOpen }) {
  const deadline = deadlineInfo(assignment, now);
  const state = submissionState(assignment);
  const action = actionFor(assignment);
  const late = isLateSubmission(assignment);
  const percent = scorePercent(assignment);
  const submittedAt = assignment.submission?.submittedAt;
  const draftAt = assignment.draft?.updatedAt;

  return (
    <article className={`ac-card ac-card-${state.key}`} aria-labelledby={`ac-title-${assignment._id}`}>
      <div className="ac-card-top">
        <span className="ac-subject">
          <span className="ac-subject-dot" aria-hidden="true" />
          {assignment.subjectName || 'General'}
        </span>
        <span className={`ac-status ac-status-${state.tone}`}>{state.label}</span>
      </div>

      <button
        type="button"
        id={`ac-title-${assignment._id}`}
        className="ac-card-title"
        onClick={() => onOpen(assignment)}
      >
        {assignment.title}
      </button>

      <div className="ac-card-meta">
        {assignment.assignedByName && (
          <span><Icon name="user" size={13} /> {assignment.assignedByName}</span>
        )}
        <span className={`ac-deadline ac-deadline-${deadline.tone}`}>
          <Icon name="calendar" size={13} />
          <time dateTime={assignment.dueDate || undefined}>{deadline.label}</time>
        </span>
        {assignment.dueDate && (
          <span className="ac-card-exact">{formatDateTime(assignment.dueDate)}</span>
        )}
      </div>

      {assignment.description && (
        <p className="ac-card-copy">{assignment.description}</p>
      )}

      <div className="ac-card-foot">
        <div className="ac-card-signals">
          <span className="ac-signal" title="Maximum score">
            <Icon name="award" size={13} /> {assignment.maxScore} pts
          </span>
          {assignment.fileName && (
            <span className="ac-signal" title={`${assignment.fileName}${assignment.fileSize ? ` · ${formatFileSize(assignment.fileSize)}` : ''}`}>
              <Icon name="fileText" size={13} /> Attachment
            </span>
          )}
          {assignment.draft && !assignment.submission && (
            <span className="ac-signal ac-signal-draft">
              <Icon name="clock" size={13} /> Saved {formatShortDate(draftAt)}
            </span>
          )}
          {assignment.submission && (
            <span className="ac-signal">
              <Icon name="checkCircle" size={13} /> {formatShortDate(submittedAt)}
            </span>
          )}
          {late && <span className="ac-tag ac-tag-warning">Submitted late</span>}
          {assignment.submission?.status === 'graded' && (
            <span className="ac-tag ac-tag-green">
              {assignment.submission.score}/{assignment.maxScore}{percent != null ? ` · ${percent}%` : ''}
            </span>
          )}
        </div>
        <button type="button" className="ac-card-action" onClick={() => onOpen(assignment)}>
          {action.label}
          <Icon name="arrowRight" size={15} />
        </button>
      </div>
    </article>
  );
}

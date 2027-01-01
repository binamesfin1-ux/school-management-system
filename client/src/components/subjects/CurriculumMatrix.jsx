import Icon from '../Icon';
import { EmptyState, ErrorState, Spinner } from '../ui/States';

function SubjectChip({ subject, onOpenSubject }) {
  return (
    <button
      type="button"
      className="subjects-chip"
      onClick={() => onOpenSubject?.(subject._id)}
      title={`Open ${subject.name}`}
    >
      <span>{subject.name}</span>
      {subject.isEes && <span className="subjects-chip-ees">Decisive</span>}
    </button>
  );
}

function SubjectChips({ subjects, onOpenSubject, emptyText }) {
  if (!subjects?.length) {
    return <div className="subjects-matrix-empty">{emptyText}</div>;
  }
  return (
    <div className="subjects-chip-row">
      {subjects.map((subject) => (
        <SubjectChip key={subject._id} subject={subject} onOpenSubject={onOpenSubject} />
      ))}
    </div>
  );
}

export default function CurriculumMatrix({ data, loading, error, onRetry, onOpenSubject, canManage = false }) {
  if (loading) return <Spinner label="Loading grade and stream structure…" />;
  if (error) {
    return (
      <ErrorState
        title="Curriculum structure unavailable"
        message={error}
        onRetry={onRetry}
      />
    );
  }

  const grades = data?.grades || [];
  if (!grades.length) {
    return (
      <EmptyState
        icon="layers"
        title="No grade structure to show yet"
        hint={canManage
          ? 'Add a subject configuration for a grade to start building the curriculum matrix.'
          : 'The curriculum matrix will appear here once the academic coordinator adds subject configurations.'}
      />
    );
  }

  return (
    <div className="subjects-matrix">
      <div className="subjects-matrix-note">
        <Icon name="info" size={15} />
        <span>
          General subjects apply to every stream in their grade. Stream-specific subjects are shown
          under the stream they belong to; no stream or subject is inferred.
        </span>
      </div>

      {grades.map((grade) => {
        const generalCount = grade.generalSubjects?.length || 0;
        const streamCount = grade.streams.reduce((sum, stream) => sum + stream.subjects.length, 0);
        const totalCount = generalCount + streamCount;
        return (
          <section key={grade.gradeLevel} className="subjects-grade-block" aria-labelledby={`grade-${grade.gradeLevel}-heading`}>
            <header className="subjects-grade-head">
              <div>
                <h3 id={`grade-${grade.gradeLevel}-heading`}>{grade.gradeLabel}</h3>
                <p>
                  {grade.activeStudents
                    ? `${grade.activeStudents} active student${grade.activeStudents === 1 ? '' : 's'}`
                    : 'No active students in this grade'}
                  {' · '}
                  {totalCount} configuration{totalCount === 1 ? '' : 's'}
                </p>
              </div>
              {grade.generalEesSubjects?.length > 0 && (
                <span className="tag tag-green">{grade.generalEesSubjects.length} general decisive</span>
              )}
            </header>

            <div className="subjects-matrix-general">
              <div className="subjects-matrix-label">
                <span>{grade.generalLabel || 'General / No stream'}</span>
                <small>{grade.streams.length ? 'Applies to every stream' : 'Grade-wide subjects'}</small>
              </div>
              <SubjectChips
                subjects={grade.generalSubjects}
                onOpenSubject={onOpenSubject}
                emptyText={totalCount === 0
                  ? 'No subjects configured for this grade.'
                  : 'No general subjects. Students rely on their stream-specific subjects.'}
              />
            </div>

            {grade.streams.length > 0 && (
              <div className="subjects-stream-grid">
                {grade.streams.map((stream) => (
                  <article key={`${grade.gradeLevel}-${stream.stream}`} className="subjects-stream-card">
                    <div className="subjects-stream-head">
                      <div>
                        <h4>{stream.streamLabel}</h4>
                        <p>
                          {stream.activeStudents
                            ? `${stream.activeStudents} active student${stream.activeStudents === 1 ? '' : 's'}`
                            : 'No active students recorded'}
                        </p>
                      </div>
                      <span className={`tag ${stream.eesSubjects?.length ? 'tag-green' : 'tag-gray'}`}>
                        {stream.eesSubjects?.length || 0} decisive
                      </span>
                    </div>
                    <SubjectChips
                      subjects={stream.subjects}
                      onOpenSubject={onOpenSubject}
                      emptyText={generalCount > 0
                        ? 'No stream-specific subjects. General subjects still apply to this stream.'
                        : totalCount > 0
                          ? 'No subjects configured for this stream.'
                          : 'No subjects configured for this grade or stream.'}
                    />
                  </article>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

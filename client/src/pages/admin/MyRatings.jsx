import React, { useEffect, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import StarRating from '../../components/ratings/StarRating';
import { EmptyState, ErrorState } from '../../components/ui/States';
import { formatDate } from '../student/ratingsUtils';
import '../student/ratings.css';

function SummaryBreakdown({ data }) {
  const count = Number(data?.ratingCount || 0);
  const overall = Number(data?.overall || 0);
  const criteria = data?.criteria || [];
  const reviews = data?.reviews || [];

  if (!count) {
    return (
      <EmptyState
        icon="star"
        title="No feedback yet"
        hint="Student ratings will appear here as anonymous aggregate results. Individual students are never identified."
      />
    );
  }

  return (
    <div className="fr-staff-breakdown">
      <div className="fr-staff-overall">
        <div>
          <span className="fr-staff-overall-label">Overall average</span>
          <strong>{overall.toFixed(1)}</strong>
          <span className="fr-staff-overall-count">{count} anonymous {count === 1 ? 'rating' : 'ratings'}</span>
        </div>
        <StarRating value={overall} readOnly size="lg" />
      </div>

      {criteria.length > 0 && (
        <div className="fr-staff-criteria">
          {criteria.map((criterion) => (
            <div className="fr-staff-criterion" key={criterion.name}>
              <span>{criterion.name}</span>
              <StarRating value={criterion.avg} readOnly size="sm" />
              <strong>{Number(criterion.avg || 0).toFixed(1)}</strong>
              <span className="fr-staff-criterion-count">({criterion.count || 0})</span>
            </div>
          ))}
        </div>
      )}

      <div className="fr-staff-reviews">
        <div className="fr-staff-reviews-head">
          <span>Anonymous written feedback</span>
          <span>{reviews.length > 6 ? `6 of ${reviews.length} shown` : `${reviews.length} shown`}</span>
        </div>
        {reviews.length === 0 ? (
          <p className="fr-staff-no-review">No written comments were submitted.</p>
        ) : reviews.slice(0, 6).map((review, index) => (
          <div className="fr-staff-review" key={`${review.createdAt || 'review'}-${index}`}>
            <div className="fr-staff-review-meta">
              <span><Icon name="lock" size={12} /> Anonymous</span>
              <span>{formatDate(review.createdAt)}</span>
            </div>
            <div className="fr-staff-review-scores">
              {(review.criteria || []).map((criterion) => (
                <span key={criterion.name}>{criterion.name}: {criterion.score}★</span>
              ))}
            </div>
            {review.review && <p>“{review.review}”</p>}
          </div>
        ))}
      </div>
    </div>
  );
}

function StaffSkeleton() {
  return (
    <div className="fr-staff-skeleton" aria-hidden="true">
      <span /><span /><span />
    </div>
  );
}

// Staff-facing rating summary. The same visual language as the student centre,
// but it only ever renders aggregate results and anonymous reviews.
export default function MyRatings({ embedded = false }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/ratings/my-summary');
      setData(res.data);
    } catch (err) {
      setError(err.response?.data?.error || 'We could not load your rating summary.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const teacherRating = data?.teacherRating;
  const exams = data?.exams || [];
  const reviews = [
    ...(teacherRating?.reviews || []),
    ...exams.flatMap((exam) => exam.reviews || [])
  ];
  const ratedExams = exams.filter((exam) => Number(exam.ratingCount || 0) > 0).length;
  const hasTeacher = Number(teacherRating?.ratingCount || 0) > 0;
  const heading = embedded ? 'My rating summary' : 'Feedback Insights';

  if (loading) {
    if (embedded) {
      return (
        <div className="fr-staff-card fr-staff-card--embedded">
          <StaffSkeleton />
        </div>
      );
    }
    return (
      <div className="page fade-in fr-page">
        <section className="fr-hero fr-hero--staff">
          <div className="fr-hero-copy">
            <p className="fr-eyebrow"><Icon name="star" size={14} /> Staff feedback</p>
            <h1>{heading}</h1>
            <p className="fr-hero-sub">Loading your anonymous aggregate results…</p>
          </div>
        </section>
        <div className="fr-staff-card"><StaffSkeleton /></div>
      </div>
    );
  }

  if (error && !data) {
    if (embedded) {
      return (
        <div className="fr-staff-card">
          <ErrorState
            title="Could not load your ratings"
            message={error}
            onRetry={load}
          />
        </div>
      );
    }
    return (
      <div className="page fade-in fr-page">
        <section className="fr-hero fr-hero--staff">
          <div className="fr-hero-copy">
            <p className="fr-eyebrow"><Icon name="star" size={14} /> Staff feedback</p>
            <h1>{heading}</h1>
          </div>
        </section>
        <ErrorState
          title="Could not load your ratings"
          message={error}
          onRetry={load}
        />
      </div>
    );
  }

  return (
    <div className={embedded ? 'fr-staff-embedded' : 'page fade-in fr-page'}>
      {!embedded && (
        <section className="fr-hero fr-hero--staff" aria-labelledby="staff-feedback-title">
          <div className="fr-hero-copy">
            <p className="fr-eyebrow"><Icon name="star" size={14} /> Staff feedback</p>
            <h1 id="staff-feedback-title">{heading}</h1>
            <p className="fr-hero-sub">
              {data?.teacher?.name ? `${data.teacher.name} — ` : ''}
              Your private aggregate of student feedback. Individual students are never identified.
            </p>
            <div className="fr-hero-pills">
              <span><Icon name="lock" size={13} /> Anonymous comments</span>
              <span><Icon name="shield" size={13} /> Aggregate results only</span>
              <span><Icon name="users" size={13} /> Students never see your averages</span>
            </div>
          </div>
          <div className="fr-hero-visual" aria-hidden="true">
            <span className="fr-hero-ring fr-hero-ring--one" />
            <span className="fr-hero-ring fr-hero-ring--two" />
            <span className="fr-hero-star"><Icon name="star" size={38} /></span>
            <span className="fr-hero-quote"><Icon name="comment" size={20} /></span>
          </div>
        </section>
      )}

      {embedded && (
        <div className="fr-staff-embedded-head">
          <div>
            <h3>{heading}</h3>
            <p>Aggregate student feedback only. Student identities are never shown.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>
            <Icon name="refresh" size={14} /> Refresh
          </button>
        </div>
      )}

      {error && <div className="fr-alert fr-alert--error" role="alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>}

      <section className="fr-stats" aria-label="Rating summary">
        <div className="fr-stat">
          <span className="fr-stat-icon"><Icon name="star" size={18} /></span>
          <div><strong>{hasTeacher ? Number(teacherRating.overall || 0).toFixed(1) : '—'}</strong><span>Your teacher average</span></div>
        </div>
        <div className="fr-stat">
          <span className="fr-stat-icon fr-stat-icon--green"><Icon name="comment" size={18} /></span>
          <div><strong>{reviews.length}</strong><span>Anonymous comments</span></div>
        </div>
        <div className="fr-stat">
          <span className="fr-stat-icon fr-stat-icon--violet"><Icon name="fileText" size={18} /></span>
          <div><strong>{ratedExams}</strong><span>Exams with feedback</span></div>
        </div>
        <div className="fr-stat">
          <span className="fr-stat-icon fr-stat-icon--amber"><Icon name="shield" size={18} /></span>
          <div><strong>Private</strong><span>No student identities</span></div>
        </div>
      </section>

      <section className={`fr-staff-card${embedded ? ' fr-staff-card--embedded' : ''}`}>
        <div className="fr-panel-head">
          <div>
            <h2>My teacher feedback</h2>
            <p>{data?.teacher?.name || 'Staff account'}{data?.teacher?.role ? ` • ${String(data.teacher.role).replace(/_/g, ' ')}` : ''}</p>
          </div>
          <span className="fr-panel-count">{Number(teacherRating?.ratingCount || 0)} ratings</span>
        </div>
        <SummaryBreakdown data={teacherRating} />
      </section>

      <section className={`fr-staff-card${embedded ? ' fr-staff-card--embedded' : ''}`}>
        <div className="fr-panel-head">
          <div>
            <h2>My exams</h2>
            <p>Feedback for examinations you created. Marks and answer keys are never part of this view.</p>
          </div>
          <span className="fr-panel-count">{exams.length} exams</span>
        </div>
        {exams.length === 0 ? (
          <EmptyState
            icon="fileText"
            title="No exams created yet"
            hint="When you create an exam, its anonymous student feedback will appear here."
          />
        ) : (
          <div className="fr-staff-exams">
            {exams.map((exam) => (
              <article className="fr-staff-exam" key={exam.targetId}>
                <div className="fr-staff-exam-head">
                  <div>
                    <h3>{exam.name}</h3>
                    <p>
                      {exam.gradeLevel ? `Grade ${exam.gradeLevel}` : 'Examination'}
                      {exam.subject ? ` • ${exam.subject}` : ''}
                    </p>
                  </div>
                  <span className="fr-panel-count">{Number(exam.ratingCount || 0)} ratings</span>
                </div>
                <SummaryBreakdown data={exam} />
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

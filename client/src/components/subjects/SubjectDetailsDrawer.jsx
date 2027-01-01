import { useEffect, useReducer, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { Spinner, ErrorState } from '../ui/States';
import {
  dependencyItems, formatDate, severityClass, severityLabel, usageOf, usageSummary
} from './subjectUtils';

const INITIAL_DETAIL_STATE = { data: null, loading: true, error: '' };

function detailReducer(state, action) {
  switch (action.type) {
    case 'start':
      return { data: null, loading: true, error: '' };
    case 'success':
      return { data: action.data, loading: false, error: '' };
    case 'error':
      return { ...state, loading: false, error: action.error };
    default:
      return state;
  }
}

function DetailStat({ label, value, hint }) {
  return (
    <div className="subjects-detail-stat">
      <span>{label}</span>
      <strong>{value}</strong>
      {hint && <small>{hint}</small>}
    </div>
  );
}

export default function SubjectDetailsDrawer({
  subjectId,
  canManage = false,
  onClose,
  onEdit,
  onDelete,
  onOpenSubject
}) {
  const [detailState, dispatchDetail] = useReducer(detailReducer, INITIAL_DETAIL_STATE);
  const { data, loading, error } = detailState;
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!subjectId) return undefined;
    const controller = new AbortController();
    let active = true;
    dispatchDetail({ type: 'start' });
    api.get(`/admin/subjects/${subjectId}`, { signal: controller.signal })
      .then((res) => {
        if (active) dispatchDetail({ type: 'success', data: res.data || null });
      })
      .catch((err) => {
        if (!active || err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') return;
        dispatchDetail({
          type: 'error',
          error: err.response?.data?.error || 'Could not load this subject.'
        });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [subjectId, reloadKey]);

  const subject = data?.subject;
  const usage = usageOf(subject);
  const siblings = data?.siblings || [];
  const diagnostics = data?.diagnostics || [];

  return (
    <Modal
      open={!!subjectId}
      onClose={onClose}
      title={<span className="subjects-drawer-title">Subject details</span>}
      placement="right"
      maxWidth={580}
      label="Subject details"
      footer={subject && canManage ? (
        <div className="subjects-drawer-footer">
          <button className="btn btn-outline btn-sm" type="button" onClick={() => onEdit?.(subject)}>
            <Icon name="edit" size={14} /> Edit configuration
          </button>
          <button className="btn btn-danger btn-sm" type="button" onClick={() => onDelete?.(subject)}>
            <Icon name="trash" size={14} /> Delete
          </button>
        </div>
      ) : undefined}
    >
      {loading && !subject ? (
        <Spinner label="Loading subject details…" />
      ) : error ? (
        <ErrorState
          title="Subject details unavailable"
          message={error}
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      ) : subject ? (
        <div className="subjects-drawer">
          <div className="subjects-drawer-hero">
            <div className="subjects-drawer-mark" aria-hidden="true">
              <Icon name="book" size={22} />
            </div>
            <div className="subjects-drawer-identity">
              <h3>{subject.name}</h3>
              <div className="subjects-inline-badges">
                <span className="tag tag-blue">{subject.gradeLabel}</span>
                <span className="tag tag-gray">{subject.streamLabel}</span>
                <span className={`tag ${subject.isEes ? 'tag-green' : 'tag-amber'}`}>
                  {subject.isEes ? 'Decisive subject' : 'Non-decisive'}
                </span>
                {subject.shared && (
                  <span className="tag tag-dark">{subject.configurationCount} configurations</span>
                )}
              </div>
            </div>
          </div>

          {data?.context?.subjectYearScoped === false && (
            <div className="subjects-drawer-note">
              <Icon name="info" size={15} />
              <span>
                This catalogue is school-wide. The configuration is not versioned by academic year
                {data.context.currentAcademicYear
                  ? ` (${data.context.academicYearIsCurrent === false ? 'latest' : 'current'} year: ${data.context.currentAcademicYear})`
                  : ''}.
              </span>
            </div>
          )}

          <section className="subjects-drawer-section" aria-labelledby="subject-overview-heading">
            <h4 id="subject-overview-heading">Overview</h4>
            <div className="subjects-detail-grid">
              <DetailStat label="Grade" value={subject.gradeLabel} />
              <DetailStat label="Stream" value={subject.streamLabel} />
              <DetailStat label="Usage" value={usageSummary(subject)} hint={`${usage.total} linked record${usage.total === 1 ? '' : 's'}`} />
              <DetailStat label="Decisive" value={subject.isEes ? 'Yes' : 'No'} hint="Grade/stream configuration" />
              <DetailStat label="Created" value={formatDate(subject.createdAt)} />
              <DetailStat label="Updated" value={formatDate(subject.updatedAt)} />
            </div>
          </section>

          <section className="subjects-drawer-section subjects-ees-panel" aria-labelledby="subject-ees-heading">
            <div className="subjects-section-heading">
              <div>
                <h4 id="subject-ees-heading">Decisive configuration</h4>
                <p>
                  Decisive designation determines whether this subject participates in the school&apos;s
                  decisive pass/fail calculation.
                </p>
              </div>
              <span className={`tag ${subject.isEes ? 'tag-green' : 'tag-gray'}`}>
                {subject.isEes ? 'Decisive' : 'Non-decisive'}
              </span>
            </div>
            <p className="subjects-muted">
              This setting belongs to the grade/stream configuration, not to the subject name globally.
              Changing it affects future decisive calculations; existing results are not recalculated automatically.
            </p>
          </section>

          <section className="subjects-drawer-section" aria-labelledby="subject-placement-heading">
            <div className="subjects-section-heading">
              <div>
                <h4 id="subject-placement-heading">Academic placement</h4>
                <p>Other configurations that share this subject name.</p>
              </div>
              <span className="tag tag-gray">{siblings.length + 1} total</span>
            </div>
            {siblings.length === 0 ? (
              <div className="subjects-drawer-empty">
                {canManage
                  ? `This is the only configuration for ${subject.name}. Add another grade or stream configuration only when the subject is actually offered there.`
                  : `This is the only configuration for ${subject.name}. Other grade or stream configurations will appear here when the subject is offered there.`}
              </div>
            ) : (
              <div className="subjects-sibling-list">
                {siblings.map((sibling) => (
                  <button
                    key={sibling._id}
                    type="button"
                    className="subjects-sibling"
                    onClick={() => onOpenSubject?.(sibling._id)}
                  >
                    <span>
                      <strong>{sibling.gradeLabel}</strong>
                      <small>{sibling.streamLabel}</small>
                    </span>
                    <span className={`tag ${sibling.isEes ? 'tag-green' : 'tag-gray'}`}>
                      {sibling.isEes ? 'Decisive' : 'Non-decisive'}
                    </span>
                    <Icon name="chevronRight" size={15} />
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="subjects-drawer-section" aria-labelledby="subject-dependencies-heading">
            <div className="subjects-section-heading">
              <div>
                <h4 id="subject-dependencies-heading">Dependencies</h4>
                <p>Where this configuration is referenced today. Counts only; no student marks are exposed here.</p>
              </div>
            </div>
            <div className="subjects-dependency-grid">
              {dependencyItems(usage).map((item) => (
                <div key={item.key} className={`subjects-dependency${item.value ? ' is-linked' : ''}`}>
                  <strong>{item.value}</strong>
                  <span>{item.label}</span>
                </div>
              ))}
            </div>
            {usage.total === 0 && (
              <p className="subjects-muted">
                {canManage
                  ? 'No linked records yet. This configuration can still be edited or removed.'
                  : 'No linked records are attached to this configuration.'}
              </p>
            )}
          </section>

          <section className="subjects-drawer-section" aria-labelledby="subject-health-heading">
            <div className="subjects-section-heading">
              <div>
                <h4 id="subject-health-heading">Configuration health</h4>
                <p>Issues directly related to this configuration or its grade/stream placement.</p>
              </div>
              <span className={`tag ${diagnostics.length ? 'tag-amber' : 'tag-green'}`}>
                {diagnostics.length ? `${diagnostics.length} issue${diagnostics.length === 1 ? '' : 's'}` : 'No issues'}
              </span>
            </div>
            {diagnostics.length === 0 ? (
              <div className="subjects-drawer-empty">No configuration issues were detected for this subject.</div>
            ) : (
              <div className="subjects-drawer-issues">
                {diagnostics.map((issue) => (
                  <div key={issue.id} className={`subjects-issue ${severityClass(issue.severity)}`}>
                    <div className="subjects-issue-top">
                      <Icon name={issue.severity === 'error' ? 'alertCircle' : issue.severity === 'warning' ? 'alertTriangle' : 'info'} size={15} />
                      <strong>{issue.title}</strong>
                      <span>{severityLabel(issue.severity)}</span>
                    </div>
                    <p>{issue.detail}</p>
                    {issue.action && <small>{issue.action}</small>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : null}
    </Modal>
  );
}

import { useEffect, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import {
  audienceLabel,
  formatDateTime,
  pollOptionLabel,
  pollState,
  resultRows,
  resultsPolicyLabel,
  stateLabel,
  stateTone,
  timingInfo
} from '../../pages/student/pollUtils';

function OptionsPreview({ poll, note }) {
  return (
    <section className="pv-options-preview" aria-label="Poll options">
      <span className="pv-eyebrow">Poll options</span>
      <ul>
        {(poll.options || []).map((option, index) => {
          const mine = Array.isArray(poll.myVote) && poll.myVote.includes(index);
          return (
            <li key={index} className={mine ? 'is-mine' : ''}>
              <span>{option}</span>
              {mine && <span className="pv-mine-tag"><Icon name="checkCircle" size={13} />Your choice</span>}
            </li>
          );
        })}
      </ul>
      {note && <p>{note}</p>}
    </section>
  );
}

function ResponseBars({ poll }) {
  const rows = resultRows(poll);
  const total = Number(poll.totalVotes || 0);
  return (
    <div className="pv-results">
        <div className="pv-results-head">
        <div>
          <span className="pv-eyebrow">{pollState(poll) === 'closed' ? 'Final results' : 'Live results'}</span>
          <h4>{total} response{total === 1 ? '' : 's'}</h4>
        </div>
        {poll.multiple && <span className="pv-results-note">Share of voters who chose each option</span>}
      </div>
      <ul className="pv-result-list">
        {rows.map(row => (
          <li key={row.index} className={row.selected ? 'is-mine' : ''}>
            <div className="pv-result-label">
              <span>
                {row.selected && <Icon name="checkCircle" size={14} />}
                {row.label}
              </span>
              <span>{row.count} · {Math.round(row.percent)}%</span>
            </div>
            <div
              className="pv-result-track"
              role="progressbar"
              aria-label={`${row.label}: ${row.count} of ${total} voters`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(row.percent)}
            >
              <span style={{ width: `${Math.max(0, Math.min(100, row.percent))}%` }} />
            </div>
          </li>
        ))}
      </ul>
      {!total && (
        <p className="pv-result-empty">No votes have been cast yet. Your response can be the first.</p>
      )}
      <p className="pv-results-foot">
        {poll.anonymous
          ? 'Individual choices are not shown. Only totals are displayed.'
          : 'Totals only — individual students are never listed.'}
      </p>
    </div>
  );
}

export default function PollWorkspace({ poll, open, now, onClose, onVoted }) {
  const [localPoll, setLocalPoll] = useState(null);
  const [selection, setSelection] = useState([]);
  const [step, setStep] = useState('vote');
  const [editing, setEditing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (!open || !poll) return;
    setLocalPoll(poll);
    setSelection(poll.myVote || []);
    setStep(poll.hasVoted ? 'done' : 'vote');
    setEditing(false);
    setSubmitting(false);
    setError('');
    setSuccess('');
  }, [poll?._id, open]);

  if (!open || !localPoll) return null;

  const state = pollState(localPoll);
  const timing = timingInfo(localPoll, now);
  const tone = stateTone(localPoll);
  const canChoose = state === 'open' && (!localPoll.hasVoted || (editing && localPoll.canVote));
  const isAnonymous = Boolean(localPoll.anonymous);
  const total = Number(localPoll.totalVotes || 0);

  function requestClose() {
    if (submitting) return;
    const original = Array.isArray(localPoll.myVote) ? localPoll.myVote : [];
    const changed = selection.length !== original.length
      || selection.some(index => !original.includes(index));
    const unsaved = step === 'confirm' || changed;
    if (unsaved && !window.confirm('Discard this response and close the poll?')) return;
    onClose?.();
  }

  function toggleOption(index) {
    if (!canChoose) return;
    setError('');
    if (localPoll.multiple) {
      setSelection(current => (
        current.includes(index) ? current.filter(item => item !== index) : [...current, index]
      ));
    } else {
      setSelection([index]);
    }
  }

  function startEditing() {
    setSelection(localPoll.myVote || []);
    setEditing(true);
    setStep('vote');
    setError('');
    setSuccess('');
  }

  async function refreshPoll() {
    try {
      const res = await api.get(`/polls/${localPoll._id}`);
      setLocalPoll(res.data.poll);
      setSelection(res.data.poll.myVote || []);
      setStep(res.data.poll.hasVoted ? 'done' : 'vote');
      setEditing(false);
      onVoted?.(res.data.poll);
    } catch {
      setError('We could not refresh this poll. Close the poll and try again.');
    }
  }

  async function submitVote() {
    if (!selection.length || submitting) return;
    setSubmitting(true);
    setError('');
    try {
      const res = await api.post(`/polls/${localPoll._id}/vote`, { choices: selection });
      setLocalPoll(res.data.poll);
      setSelection(res.data.poll.myVote || []);
      setStep('done');
      setEditing(false);
      setSuccess('Your vote has been recorded.');
      onVoted?.(res.data.poll);
    } catch (err) {
      const message = err.response?.data?.error || 'Your vote could not be submitted. Check your connection and try again.';
      setError(message);
      if (err.response?.status === 409) await refreshPoll();
    } finally {
      setSubmitting(false);
    }
  }

  const selectedLabels = selection.map(index => pollOptionLabel(localPoll, index)).filter(Boolean);
  // The server decides whether results may be released. `always` therefore shows
  // live totals even before this student votes; `after_vote`, `after_close` and
  // `scheduled` stay hidden until the server flips resultsAvailable.
  const showResults = Boolean(localPoll.resultsAvailable);
  const showVoteForm = canChoose && (step === 'vote' || step === 'confirm');
  const showConfirmation = step === 'confirm';

  return (
    <Modal open={open} onClose={requestClose} title="School poll" maxWidth={760}>
      <div className="pv-work">
        <header className="pv-work-head">
          <div className="pv-work-kicker">
            <span className="pv-category"><Icon name="poll" size={13} />{localPoll.category || 'General'}</span>
            <span className={`pv-badge is-${tone}`}>{stateLabel(localPoll)}</span>
          </div>
          <h2>{localPoll.title}</h2>
          {localPoll.description
            ? <p className="pv-work-description">{localPoll.description}</p>
            : <p className="pv-work-description">Open this poll to review the question and choose your response.</p>}
        </header>

        <div className="pv-work-meta">
          <div>
            <span>Opens</span>
            <strong>{localPoll.openingDate ? formatDateTime(localPoll.openingDate) : 'Immediately'}</strong>
          </div>
          <div>
            <span>Closes</span>
            <strong>{localPoll.closingDate ? formatDateTime(localPoll.closingDate) : 'No closing date'}</strong>
          </div>
          <div>
            <span>Who can vote</span>
            <strong>{audienceLabel(localPoll)}</strong>
          </div>
          <div>
            <span>Format</span>
            <strong>{localPoll.multiple ? 'Choose one or more' : 'Choose one'}</strong>
          </div>
        </div>

        <div className="pv-work-notes">
          <p><Icon name="clock" size={15} /><span>{timing.label}{timing.detail ? ` · ${timing.detail}` : ''}</span></p>
          <p><Icon name="eye" size={15} /><span>{resultsPolicyLabel(localPoll)}</span></p>
          <p>
            <Icon name={isAnonymous ? 'lock' : 'users'} size={15} />
            <span>
              {isAnonymous
                ? 'Your individual choice is not shown to other students or in results. A private vote record prevents duplicate voting.'
                : 'Your choice is visible only to you; everyone sees totals only.'}
            </span>
          </p>
          {!localPoll.allowVoteChange && (
            <p><Icon name="alertCircle" size={15} /><span>A vote cannot be changed after it is submitted.</span></p>
          )}
        </div>

        {error && (
          <div className="pv-alert is-error" role="alert">
            <Icon name="alertCircle" size={17} />
            <span>{error}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={refreshPoll}>Refresh poll</button>
          </div>
        )}
        {success && (
          <div className="pv-alert is-success" role="status">
            <Icon name="checkCircle" size={17} /><span>{success}</span>
          </div>
        )}

        {state === 'upcoming' && (
          <div className="pv-state-note">
            <Icon name="clock" size={22} />
            <div>
              <strong>Voting has not opened yet</strong>
              <p>This poll opens {localPoll.openingDate ? formatDateTime(localPoll.openingDate) : 'soon'}. You can review the question and options now.</p>
            </div>
          </div>
        )}

        {state === 'closed' && (
          <div className="pv-state-note">
            <Icon name="lock" size={22} />
            <div>
              <strong>This poll is closed</strong>
              <p>{showResults ? 'The results are available below.' : resultsPolicyLabel(localPoll)}</p>
            </div>
          </div>
        )}

        {state === 'open' && localPoll.hasVoted && !editing && (
          <div className="pv-voted-panel">
            <div>
              <span className="pv-voted-icon"><Icon name="checkCircle" size={22} /></span>
              <div>
                <strong>Your vote is on record</strong>
                <p>
                  Recorded {localPoll.votedAt ? formatDateTime(localPoll.votedAt) : 'while this poll was open'}.
                  {isAnonymous ? ' Your selection remains private.' : ' You can review the totals below.'}
                </p>
              </div>
            </div>
            {localPoll.canVote && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={startEditing}>Change vote</button>
            )}
          </div>
        )}

        {showVoteForm && !showConfirmation && (
          <section className="pv-vote" aria-labelledby="pv-vote-heading">
            <div className="pv-vote-head">
              <div>
                <span className="pv-eyebrow">Your response</span>
                <h3 id="pv-vote-heading">{localPoll.multiple ? 'Select every option you agree with' : 'Select one option'}</h3>
              </div>
              <span className="pv-selection-count">{selection.length} selected</span>
            </div>
            <div className={`pv-options ${localPoll.multiple ? 'is-multiple' : 'is-single'}`} role={localPoll.multiple ? 'group' : 'radiogroup'} aria-labelledby="pv-vote-heading">
              {(localPoll.options || []).map((option, index) => {
                const checked = selection.includes(index);
                return (
                  <label key={index} className={`pv-option ${checked ? 'is-checked' : ''}`}>
                    <input
                      type={localPoll.multiple ? 'checkbox' : 'radio'}
                      name="poll-choice"
                      checked={checked}
                      onChange={() => toggleOption(index)}
                      disabled={submitting}
                    />
                    <span className="pv-option-mark" aria-hidden="true">
                      {checked && <Icon name="checkCircle" size={15} />}
                    </span>
                    <span>{option}</span>
                  </label>
                );
              })}
            </div>
            <div className="pv-vote-actions">
              <span className="pv-vote-hint">
                {localPoll.multiple
                  ? 'Choose at least one option. You may select more than one.'
                  : 'Choose one option, then review your vote.'}
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!selection.length || submitting}
                onClick={() => setStep('confirm')}
              >
                Review vote<Icon name="chevronRight" size={16} />
              </button>
            </div>
          </section>
        )}

        {showConfirmation && (
          <section className="pv-confirm" aria-labelledby="pv-confirm-heading">
            <span className="pv-eyebrow">Confirm your vote</span>
            <h3 id="pv-confirm-heading">Is this your final answer?</h3>
            <ul>
              {selectedLabels.map((label, index) => (
                <li key={`${label}-${index}`}><Icon name="checkCircle" size={15} />{label}</li>
              ))}
            </ul>
            <p>
              {localPoll.allowVoteChange
                ? 'You can change this answer while the poll remains open.'
                : 'This vote is final and cannot be changed after submission.'}
            </p>
            <div className="pv-confirm-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setStep('vote')} disabled={submitting}>
                Back
              </button>
              <button type="button" className="btn btn-primary" onClick={submitVote} disabled={submitting}>
                {submitting ? 'Submitting…' : 'Submit vote'}
              </button>
            </div>
          </section>
        )}

        {state === 'upcoming' && (
          <OptionsPreview
            poll={localPoll}
            note={localPoll.resultsAvailable ? resultsPolicyLabel(localPoll) : 'Results and voting will become available when this poll opens.'}
          />
        )}

        {(state === 'open' || state === 'closed') && showResults && <ResponseBars poll={localPoll} />}

        {state === 'closed' && !showResults && (
          <>
            <OptionsPreview poll={localPoll} />
            <div className="pv-results-locked">
              <Icon name="lock" size={22} />
              <div>
                <strong>Results have not been released</strong>
                <p>{resultsPolicyLabel(localPoll)}</p>
              </div>
            </div>
          </>
        )}
        {state === 'open' && localPoll.hasVoted && !editing && !showResults && (
          <>
            <OptionsPreview poll={localPoll} note={localPoll.anonymous ? 'Your choice is private.' : undefined} />
            <div className="pv-results-locked">
              <Icon name="eye" size={22} />
              <div>
                <strong>Results are not available yet</strong>
                <p>{resultsPolicyLabel(localPoll)}</p>
              </div>
            </div>
          </>
        )}

        <footer className="pv-work-footer">
          <span>
            {localPoll.optionCount || localPoll.options?.length || 0} options
            {total > 0 && showResults ? ` · ${total} response${total === 1 ? '' : 's'}` : ''}
          </span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={requestClose}>Close</button>
        </footer>
      </div>
    </Modal>
  );
}

import Icon from '../Icon';
import { audienceLabel, pollState, stateLabel, stateTone, timingInfo } from '../../pages/student/pollUtils';

function actionLabel(poll) {
  const state = pollState(poll);
  if (state === 'upcoming') return 'View details';
  if (state === 'closed') return poll.resultsAvailable ? 'View results' : 'View poll';
  if (poll.hasVoted) {
    if (poll.resultsAvailable) return 'View results';
    return poll.canVote ? 'Review your vote' : 'View poll';
  }
  return 'Vote now';
}

export default function PollCard({ poll, now, onOpen }) {
  const state = pollState(poll);
  const timing = timingInfo(poll, now);
  const tone = stateTone(poll);
  const total = Number(poll.totalVotes || 0);
  const titleId = `pv-title-${poll._id}`;

  return (
    <article className={`pv-card is-${tone} ${poll.hasVoted ? 'is-voted' : ''}`} aria-labelledby={titleId}>
      <div className="pv-card-top">
        <span className="pv-category"><Icon name="poll" size={13} />{poll.category || 'General'}</span>
        <span className={`pv-badge is-${tone}`}>{stateLabel(poll)}</span>
      </div>

      <h3 id={titleId} className="pv-card-title">
        <button type="button" className="pv-card-title-button" onClick={() => onOpen(poll)}>
          {poll.title}
        </button>
      </h3>

      <p className="pv-card-description">
        {poll.description || 'Open this poll to read the full question, check the rules and make your voice heard.'}
      </p>

      <div className="pv-card-meta">
        <span className={state === 'open' ? 'is-urgent' : ''}>
          <Icon name="clock" size={14} />{timing.label}
        </span>
        <span><Icon name="users" size={14} />{audienceLabel(poll)}</span>
        <span><Icon name={poll.multiple ? 'checkCircle' : 'poll'} size={14} />
          {poll.optionCount || poll.options?.length || 0} options{poll.multiple ? ' · choose more than one' : ''}
        </span>
        {poll.anonymous && <span><Icon name="lock" size={14} />Private choice</span>}
      </div>

      <div className="pv-card-footer">
        <div className="pv-card-signals">
          {poll.hasVoted && <span className="pv-voted"><Icon name="checkCircle" size={14} />You voted</span>}
          {poll.resultsAvailable && (
            <span className="pv-participants">
              {total} response{total === 1 ? '' : 's'}
            </span>
          )}
          {!poll.resultsAvailable && state === 'closed' && (
            <span className="pv-muted-signal">Results not released</span>
          )}
        </div>
        <button type="button" className="pv-card-action" onClick={() => onOpen(poll)}>
          {actionLabel(poll)}<Icon name="chevronRight" size={15} />
        </button>
      </div>
    </article>
  );
}

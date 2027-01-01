import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { useRoleFlags } from '../../utils/portal';
import '../../components/portal.css';
import '../pages.css';
import '../../components/premium.css';

const STATUS_TONE = {
  pending: 'amber',
  additional_info_required: 'amber',
  under_review: 'blue',
  approved: 'green',
  rejected: 'red',
  incomplete: 'blue'
};

const STATUS_LABEL = {
  pending: 'Pending',
  additional_info_required: 'Info needed',
  under_review: 'Under review',
  approved: 'Approved',
  rejected: 'Rejected',
  incomplete: 'Incomplete'
};

const QUICK_ACTIONS = [
  { to: '/registrar/admissions', icon: 'clipboardList', title: 'Admissions queue', sub: 'Review and decide applications' },
  { to: '/registrar/students', icon: 'users', title: 'Students', sub: 'Enrolled records and profiles' },
  { to: '/registrar/transfers', icon: 'refresh', title: 'Transfers', sub: 'Joining and leaving students' },
  { to: '/registrar/id-cards', icon: 'idCard', title: 'ID cards', sub: 'Print and reissue cards' },
  { to: '/registrar/payment-settings', icon: 'creditCard', title: 'Payment settings', sub: 'Fees and verification rules' },
  { to: '/registrar/family-portal', icon: 'usersRound', title: 'Family portal', sub: 'Messages to guardians' },
  { to: '/registrar/polls', icon: 'poll', title: 'Polls', sub: 'Ask the school community' },
  { to: '/registrar/absence', icon: 'calendarOff', title: 'Leave & absence', sub: 'Review attendance requests' }
];

const fmtDate = (d) => {
  if (!d) return '—';
  const date = new Date(d);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
};

function Stat({ icon, tone, label, value, hint }) {
  return (
    <article className={`pm-stat pm-tone-${tone}`}>
      <span className="pm-stat-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        {hint && <span className="pm-stat-hint">{hint}</span>}
      </div>
    </article>
  );
}

export default function RegistrarDashboard() {
  const { canEditAdmissions } = useRoleFlags();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/registrar/overview')
      .then((res) => setData(res.data))
      .catch((e) => setError(e.response?.data?.error || 'Could not load the admissions overview.'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="pm-page page" aria-busy="true" aria-label="Loading the admissions overview">
        <div className="pm-skeleton" style={{ height: 170 }} />
        <div className="pm-stat-grid">
          {[0, 1, 2, 3, 4].map((key) => <div className="pm-skeleton" style={{ height: 84 }} key={key} />)}
        </div>
        <div className="pm-grid ratio-2-1">
          <div className="pm-skeleton" style={{ height: 300 }} />
          <div className="pm-skeleton" style={{ height: 300 }} />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pm-page page">
        <div className="pm-alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>Admissions overview could not be loaded</strong>
            <p style={{ margin: '3px 0 0' }}>{error}</p>
          </div>
        </div>
      </div>
    );
  }

  const { counts = {}, paymentMode, paymentRequired, recent = [] } = data;
  const pipeline = [
    { label: 'Pending', value: counts.pending || 0, tone: 'amber' },
    { label: 'Incomplete', value: counts.incomplete || 0, tone: 'violet' },
    { label: 'Approved', value: counts.approved || 0, tone: 'green' },
    { label: 'Rejected', value: counts.rejected || 0, tone: 'red' }
  ];
  const total = pipeline.reduce((sum, item) => sum + item.value, 0);
  const modeLabel = paymentMode ? paymentMode.charAt(0).toUpperCase() + paymentMode.slice(1) : 'Not set';

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" /> Registrar workspace</span>
          <h1 className="pm-title">Admissions overview</h1>
          <p className="pm-subtitle">
            The front door of the school. Track applications through the queue, keep payment
            verification honest, and hand approved families their credentials without friction.
          </p>
          <div className="pm-chips">
            <span className={`pm-chip ${counts.pending ? 'is-warning' : 'is-ok'}`}>
              <Icon name={counts.pending ? 'clock' : 'checkCircle'} size={13} />
              {counts.pending ? `${counts.pending} awaiting review` : 'Queue is clear'}
            </span>
            <span className="pm-chip"><Icon name="creditCard" size={13} /> {modeLabel} payment</span>
            <span className="pm-chip">
              <Icon name={paymentRequired ? 'lock' : 'checkCircle'} size={13} />
              {paymentRequired ? 'Receipt required' : 'No receipt needed'}
            </span>
            <span className="pm-chip"><Icon name="users" size={13} /> {counts.students || 0} students enrolled</span>
          </div>
        </div>
        <div className="pm-hero-actions">
          <Link to="/registrar/admissions" className="btn btn-primary">
            <Icon name="clipboardList" size={15} />
            {canEditAdmissions ? 'Open admissions queue' : 'View admissions queue'}
          </Link>
          <Link to="/registrar/payment-settings" className="btn btn-outline">
            <Icon name="creditCard" size={15} /> Payment settings
          </Link>
        </div>
      </header>

      <section className="pm-stat-grid" aria-label="Admissions summary">
        <Stat
          icon="clock"
          tone="amber"
          label="Awaiting review"
          value={counts.pending ?? 0}
          hint={counts.awaitingPayment ? `${counts.awaitingPayment} need payment verified` : 'Payments in order'}
        />
        <Stat icon="edit" tone="violet" label="Drafts incomplete" value={counts.incomplete ?? 0} hint="Applicants yet to submit" />
        <Stat icon="checkCircle" tone="green" label="Approved" value={counts.approved ?? 0} hint="Accounts generated" />
        <Stat icon="alert" tone="red" label="Rejected" value={counts.rejected ?? 0} hint="Closed applications" />
        <Stat icon="users" tone="blue" label="Enrolled students" value={counts.students ?? 0} hint="On the school roll" />
      </section>

      <div className="pm-grid ratio-2-1">
        <section className="pm-panel" aria-label="Latest applications">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Queue</span>
              <h2 className="pm-panel-title">Latest applications</h2>
              <p className="pm-panel-sub">The most recent families to reach the registrar&apos;s desk.</p>
            </div>
            <Link to="/registrar/admissions" className="pm-panel-link">Full queue <Icon name="chevronRight" size={13} /></Link>
          </div>

          {!recent.length ? (
            <div className="pm-empty">
              <span className="pm-empty-icon"><Icon name="inbox" size={17} /></span>
              <div>
                <strong>No registrations yet</strong>
                <p>New applications will appear here as families register.</p>
              </div>
            </div>
          ) : (
            <div className="pm-list">
              {recent.map((r) => {
                const paymentBadge = r.payment?.required && !r.payment?.verified
                  ? <span className="pm-badge amber"><span className="pm-badge-dot" /> Unverified</span>
                  : r.payment?.verified
                    ? <span className="pm-badge green"><span className="pm-badge-dot" /> Paid</span>
                    : <span className="pm-badge muted">No fee</span>;
                return (
                  <div className="pm-row" key={r._id}>
                    <div className="pm-row-main">
                      <span className="pm-avatar round" aria-hidden="true">
                        {(r.studentInfo?.fullName || '?').slice(0, 2).toUpperCase()}
                      </span>
                      <div>
                        <span className="pm-row-title">{r.studentInfo?.fullName || 'Unnamed applicant'}</span>
                        <span className="pm-row-sub">
                          Grade {r.grade ?? '—'} · {r.section || 'No section'} · {fmtDate(r.createdAt)}
                        </span>
                      </div>
                    </div>
                    <div className="pm-row-side">
                      {paymentBadge}
                      <span className={`pm-badge ${STATUS_TONE[r.status] || 'blue'}`}>
                        {STATUS_LABEL[r.status] || r.status}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className="pm-panel" aria-label="Admissions pipeline">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Pipeline</span>
                <h2 className="pm-panel-title">Queue health</h2>
                <p className="pm-panel-sub">{total} application{total === 1 ? '' : 's'} on file.</p>
              </div>
              <span className="pm-count-pill">{total}</span>
            </div>
            <div className="pm-bars">
              {pipeline.map((item) => (
                <div className="pm-bar-row" key={item.label}>
                  <span className="pm-bar-label">{item.label}</span>
                  <span className="pm-bar-track">
                    <span
                      className={`pm-bar-fill ${item.tone}`}
                      style={{ width: `${total ? Math.round((item.value / total) * 100) : 0}%` }}
                    />
                  </span>
                  <strong>{item.value}</strong>
                </div>
              ))}
            </div>
          </section>

          <section className="pm-panel" aria-label="Payment policy">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Finance</span>
                <h2 className="pm-panel-title">Payment policy</h2>
                <p className="pm-panel-sub">Rules applied before an approval is allowed.</p>
              </div>
            </div>
            <div className="pm-facts">
              <div className="pm-fact"><span>Mode</span><strong>{modeLabel}</strong></div>
              <div className="pm-fact"><span>Receipt</span><strong>{paymentRequired ? 'Required' : 'Not required'}</strong></div>
              <div className="pm-fact"><span>Awaiting</span><strong>{counts.awaitingPayment ?? 0}</strong></div>
            </div>
            <div style={{ marginTop: 12 }}>
              <div className={`pm-alert ${paymentRequired ? 'is-warning' : 'is-success'}`}>
                <Icon name={paymentRequired ? 'lock' : 'checkCircle'} size={16} />
                <span>
                  {paymentRequired
                    ? 'A verified receipt is required before an application can be approved.'
                    : 'Approval does not wait for payment under the current rules.'}
                </span>
              </div>
              <div style={{ marginTop: 10 }}>
                <Link to="/registrar/payment-settings" className="pm-panel-link">
                  Open payment settings <Icon name="chevronRight" size={13} />
                </Link>
              </div>
            </div>
          </section>
        </div>
      </div>

      <section className="pm-panel" aria-label="Quick actions">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Shortcuts</span>
            <h2 className="pm-panel-title">Registrar tools</h2>
            <p className="pm-panel-sub">Everyday destinations for the admissions office.</p>
          </div>
        </div>
        <div className="pm-quick-grid">
          {QUICK_ACTIONS.map((action) => (
            <Link to={action.to} className="pm-quick" key={action.to}>
              <span className="pm-quick-icon"><Icon name={action.icon} size={16} /></span>
              <span className="pm-quick-copy">
                <strong>{action.title}</strong>
                <span>{action.sub}</span>
              </span>
              <Icon name="chevronRight" size={14} />
            </Link>
          ))}
        </div>
      </section>

    </div>
  );
}

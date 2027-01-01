import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import ReportCardDocument from '../../components/report/ReportCardDocument';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

const TYPE_LABEL = {
  frequent_absence: 'Frequent absences',
  low_marks: 'Low marks',
  grade_decline: 'Grade decline',
  unacknowledged_absence: 'Unanswered absence alert'
};

function isOpen(report) {
  return report.status !== 'acknowledged' && report.status !== 'dismissed' && report.status !== 'resolved';
}

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function ParentReports() {
  const navigate = useNavigate();
  const [children, setChildren] = useState([]);
  const [cards, setCards] = useState([]);
  const [attention, setAttention] = useState([]);
  const [openCardId, setOpenCardId] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([
      api.get('/family/children').then(res => {
        setChildren((res.data.children || []).map(c => c.student).filter(Boolean));
      }).catch(() => setChildren([])),
      api.get('/family/report-cards').then(res => setCards(res.data.cards || [])).catch(() => setCards([])),
      api.get('/family/attention-reports').then(res => setAttention(res.data.reports || [])).catch(() => setAttention([]))
    ]).finally(() => setLoading(false));
  }, []);

  const openCards = useMemo(() => attention.filter(isOpen), [attention]);
  const selectedCard = cards.find(card => card._id === openCardId) || cards[0] || null;

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Records</span>
          <h1 className="pm-title">Reports</h1>
          <p className="pm-subtitle">
            The official report cards the school has published for your children, plus the
            automatic attention reports that explain where support may be needed.
          </p>
          <div className="pm-chips">
            <span className="pm-chip is-accent"><Icon name="award" size={13} />{cards.length} published</span>
            <span className={`pm-chip ${openCards.length ? 'is-warning' : 'is-ok'}`}>
              <Icon name={openCards.length ? 'alert' : 'checkCircle'} size={13} />
              {openCards.length ? `${openCards.length} open reports` : 'Nothing open'}
            </span>
            <span className="pm-chip">{children.length} {children.length === 1 ? 'child' : 'children'} linked</span>
          </div>
        </div>
      </section>

      <div className="pm-stat-grid">
        <div className="pm-stat pm-tone-violet">
          <span className="pm-stat-icon"><Icon name="award" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{cards.length}</span>
            <span className="pm-stat-label">Published report cards</span>
            <span className="pm-stat-hint">Official school records</span>
          </div>
        </div>
        <div className={`pm-stat ${openCards.length ? 'pm-tone-amber' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name={openCards.length ? 'alert' : 'checkCircle'} size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{openCards.length}</span>
            <span className="pm-stat-label">Open attention reports</span>
            <span className="pm-stat-hint">{openCards.length ? 'Still need your reply' : 'All reviewed'}</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-blue">
          <span className="pm-stat-icon"><Icon name="users" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{children.length}</span>
            <span className="pm-stat-label">{children.length === 1 ? 'Child linked' : 'Children linked'}</span>
            <span className="pm-stat-hint">Students on this account</span>
          </div>
        </div>
      </div>

      <div className="fp-section-head">
        <div>
          <h2 className="fp-section-title">
            Attention reports
            {openCards.length > 0 && <span className="fp-count">{openCards.length}</span>}
          </h2>
          <p className="fp-section-sub">Created automatically by the school system — frequent absence, low marks, grade decline or an unanswered absence alert.</p>
        </div>
        <button className="fp-link" onClick={() => navigate('/parent/attention-reports')}>
          Manage reports →
        </button>
      </div>

      {attention.length === 0 ? (
        <div className="fp-card">
          <div className="fp-empty">
            <div className="fp-empty-icon" aria-hidden="true">✅</div>
            <div className="fp-empty-title">No attention reports</div>
            <div className="fp-empty-hint">Nothing needs your attention right now. New reports appear here automatically.</div>
          </div>
        </div>
      ) : (
        <div className="fp-grid fp-grid--attention">
          {attention.slice(0, 6).map(report => {
            const open = isOpen(report);
            return (
              <article
                key={report._id}
                className="fp-card fp-card--attention"
                style={{ '--sev-color': open ? 'var(--amber)' : 'var(--divider)' }}
              >
                <div className="fp-attention-head">
                  <span className="fp-attention-icon" aria-hidden="true">{open ? '⚠️' : '✅'}</span>
                  <div style={{ minWidth: 0 }}>
                    <div className="fp-attention-title">{TYPE_LABEL[report.type] || report.type}</div>
                    <div className="fp-attention-child">{report.studentName}</div>
                  </div>
                  <span className={`fp-pill ${open ? `fp-pill--${report.severity || 'watch'}` : report.status === 'resolved' ? 'fp-pill--muted' : 'fp-pill--ok'}`} style={{ marginLeft: 'auto' }}>
                    {open ? report.severity : report.status === 'resolved' ? 'Resolved' : 'Acknowledged'}
                  </span>
                </div>
                <p className="fp-attention-body">{report.body || report.title}</p>
                <div className="fp-attention-foot">
                  <span className="fp-attention-date">{fmtDate(report.createdAt)}</span>
                  <button className="btn btn-ghost btn-sm" onClick={() => navigate('/parent/attention-reports')}>
                    {open ? 'Acknowledge' : 'Open'}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="fp-section-head">
        <div>
          <h2 className="fp-section-title">Official report cards</h2>
          <p className="fp-section-sub">Frozen, published records — the exact grades, rank and attendance the school released.</p>
        </div>
      </div>

      {loading ? (
        <div className="fp-skeleton" />
      ) : cards.length === 0 ? (
        <div className="fp-card">
          <div className="fp-empty">
            <div className="fp-empty-icon" aria-hidden="true">🏅</div>
            <div className="fp-empty-title">No published report card yet</div>
            <div className="fp-empty-hint">
              Your school has not published a report card for your children. When it does, the full
              document appears here to view and print.
            </div>
          </div>
        </div>
      ) : (
        <div className="fp-split">
          <div className="fp-card">
            <div className="fp-section-title" style={{ fontSize: 14, marginBottom: 12 }}>Available cards</div>
            <div className="fp-thread-list" style={{ maxHeight: 520 }}>
              {cards.map(card => (
                <button
                  key={card._id}
                  type="button"
                  className={`fp-thread${selectedCard?._id === card._id ? ' is-active' : ''}`}
                  onClick={() => setOpenCardId(card._id)}
                >
                  <span className="fp-thread-avatar">{(card.studentName || '?')[0]?.toUpperCase()}</span>
                  <span className="fp-thread-main">
                    <span className="fp-thread-name" style={{ display: 'block' }}>{card.studentName || card.studentId}</span>
                    <span className="fp-thread-sub" style={{ display: 'block' }}>
                      {card.academicYear || `Grade ${card.grade}`}
                      {card.semester ? ` · Semester ${card.semester}` : ''}
                    </span>
                  </span>
                  <span className={`fp-pill ${card.status === 'published' ? 'fp-pill--ok' : 'fp-pill--muted'}`}>
                    {card.status === 'published' ? 'Published' : 'Draft'}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="fp-card">
            <div className="fp-row" style={{ marginBottom: 12 }}>
              <div>
                <div className="fp-section-title" style={{ fontSize: 14 }}>{selectedCard?.studentName || 'Report card'}</div>
                <div className="fp-muted">
                  {selectedCard?.academicYear || ''}
                  {selectedCard?.semester ? ` · Semester ${selectedCard.semester}` : ''}
                </div>
              </div>
              <span className="fp-spacer" />
              <button className="btn btn-ghost btn-sm" onClick={() => window.print()}>Print</button>
            </div>
            {selectedCard ? (
              <ReportCardDocument report={selectedCard.presentation} rawCard={selectedCard} />
            ) : (
              <div className="fp-muted">Select a card to view it.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

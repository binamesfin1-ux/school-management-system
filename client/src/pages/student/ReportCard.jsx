import { useState, useEffect } from 'react';
import api from '../../api';
import ReportCardDocument from '../../components/report/ReportCardDocument';
import '../pages.css';

export default function ReportCard() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  // Frozen, published cards (item 15): the record the school officially
  // released for each academic year. The live view recomputes from today's
  // marks and is offered as a preview only.
  const [published, setPublished] = useState([]);
  const [pendingDraft, setPendingDraft] = useState(false);
  const [selected, setSelected] = useState(null);
  const [view, setView] = useState('published');

  useEffect(() => {
    api.get('/student/report-card')
      .then((res) => setData(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
    api.get('/student/report-cards')
      .then((res) => {
        const cards = res.data.cards || [];
        setPublished(cards);
        setPendingDraft(!!res.data.hasDrafts);
        if (cards.length > 0) { setSelected(cards[0]); setView('published'); }
        else setView('live');
      })
      .catch(() => {});
  }, []);

  if (loading) return <div className="page"><div className="spinner" /></div>;
  if (!data) return <div className="page"><div className="empty">Failed to load report card.</div></div>;

  const hasPublished = published.length > 0;
  const showingPublished = hasPublished && view === 'published' && selected;
  const document = showingPublished
    ? <ReportCardDocument report={selected.presentation} rawCard={selected} />
    : <ReportCardDocument report={data.presentation} />;

  return (
    <div className="page fade-in">
      <div className="flex justify-between items-center mb-4" style={{ flexWrap: 'wrap', gap: 8 }}>
        <h2 className="page-title" style={{ margin: 0 }}>Official Academic Report</h2>
        <button className="btn btn-primary rc-no-print" onClick={() => window.print()}>Print report</button>
      </div>

      <div className="rc-no-print" style={{ marginBottom: 16 }}>
        <div className="flex gap-2" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          {hasPublished && (
            <button className={`btn btn-sm ${view === 'published' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setView('published')}>
              Published record
            </button>
          )}
          <button className={`btn btn-sm ${view === 'live' ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setView('live')}>
            Current preview
          </button>
          {!hasPublished && pendingDraft && (
            <span className="text-muted" style={{ fontSize: 13 }}>
              Your report for this year is being prepared and will appear here once the school publishes it.
            </span>
          )}
          {!hasPublished && !pendingDraft && (
            <span className="text-muted" style={{ fontSize: 13 }}>
              No report card has been published for you yet — this is a live preview from your current marks.
            </span>
          )}
        </div>

        {hasPublished && view === 'published' && (
          <div className="filters" style={{ marginTop: 10, flexWrap: 'wrap' }}>
            {published.map(c => (
              <button
                key={c._id}
                className={`btn btn-sm ${selected?._id === c._id ? 'btn-primary' : 'btn-ghost'}`}
                onClick={() => setSelected(c)}
              >
                {c.academicYear || `Grade ${c.grade}`}
              </button>
            ))}
          </div>
        )}
        {view === 'live' && (
          <div className="text-muted" style={{ fontSize: 12, marginTop: 8 }}>
            Preview only. It recomputes from your current marks and is not an official record until the school publishes it.
          </div>
        )}
      </div>

      {document}
    </div>
  );
}

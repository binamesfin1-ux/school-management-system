import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../api';
import SiteFooter from '../components/SiteFooter';
import './pages.css';

// Public authenticity check reached by scanning the QR on a printed report.
// It shows only what the server's verification payload contains — never the
// student's marks, comments or any other part of the record.
export default function PublicReportVerify() {
  const { ref } = useParams();
  const [state, setState] = useState({ status: 'loading', data: null, error: '' });

  useEffect(() => {
    let alive = true;
    api.get(`/report-cards/verify/${encodeURIComponent(ref || '')}`)
      .then(res => { if (alive) setState({ status: 'done', data: res.data, error: '' }); })
      .catch(err => {
        if (!alive) return;
        const status = err.response?.status;
        setState({
          status: 'done',
          data: err.response?.data || null,
          error: status === 404 ? 'Unknown report reference.' : 'Could not verify this report right now.'
        });
      });
    return () => { alive = false; };
  }, [ref]);

  const data = state.data;
  const ok = !!(data && data.valid);

  return (
    <div className="public-route">
    <div className="page fade-in" style={{ width: '100%', maxWidth: 620, margin: '0 auto', padding: '40px 16px' }}>
      <div className="glass panel">
        <div className="panel-title">Report verification</div>

        {state.status === 'loading' && <div className="spinner" />}

        {state.status === 'done' && ok && (
          <>
            <div className="tag tag-green" style={{ marginBottom: 12 }}>Authentic report</div>
            <div style={{ fontSize: 14, lineHeight: 2 }}>
              <div><strong>School:</strong> {data.schoolName || '—'}</div>
              <div><strong>Document:</strong> {data.reportTitle}</div>
              <div><strong>Student:</strong> {data.studentName || '—'}</div>
              <div><strong>Academic year:</strong> {data.academicYear || '—'}</div>
              <div><strong>Grade / section:</strong> {data.grade ?? '—'}{data.section ? ` · ${data.section}` : ''}</div>
              <div><strong>Result:</strong> {data.result || '—'}</div>
              <div><strong>Issued:</strong> {data.issueDate ? new Date(data.issueDate).toLocaleDateString() : '—'}</div>
              <div className="text-muted" style={{ fontSize: 12 }}><strong>Reference:</strong> {data.reference}</div>
            </div>
            <div className="text-muted" style={{ fontSize: 12, marginTop: 12 }}>
              This confirms the report was issued by the school. It does not display the student's marks.
            </div>
          </>
        )}

        {state.status === 'done' && !ok && (
          <>
            <div className="tag tag-red" style={{ marginBottom: 12 }}>Not verified</div>
            <div className="text-muted" style={{ fontSize: 13 }}>
              {state.error || 'This report reference is not an issued, published report.'}
            </div>
          </>
        )}

        <div style={{ marginTop: 16 }}>
          <Link className="btn btn-ghost btn-sm" to="/">Back to home</Link>
        </div>
      </div>
    </div>
    <SiteFooter variant="public" />
    </div>
  );
}

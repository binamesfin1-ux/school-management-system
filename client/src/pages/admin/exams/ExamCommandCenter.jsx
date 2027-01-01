import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../../../api';
import { useAuth } from '../../../context/AuthContext';
import { useRoleFlags } from '../../../utils/portal';
import Icon from '../../../components/Icon';
import ExamMonitor from './ExamMonitor';
import '../../pages.css';
import './examOversight.css';

export default function ExamCommandCenter() {
  const { examId } = useParams();
  const { session: authSession } = useAuth();
  const { base } = useRoleFlags();
  const [tab, setTab] = useState(examId ? 'live' : 'print');
  const [liveExamId, setLiveExamId] = useState(examId || '');

  const [exams, setExams] = useState([]);
  const [students, setStudents] = useState([]);
  const [selectedExam, setSelectedExam] = useState(examId || '');
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [results, setResults] = useState([]);
  const [examTitle, setExamTitle] = useState('');
  const [printLoading, setPrintLoading] = useState(false);
  const [fetching, setFetching] = useState(true);

  useEffect(() => {
    setLiveExamId(examId || '');
    if (examId) {
      setTab('live');
      setSelectedExam(examId);
    }
  }, [examId]);

  useEffect(() => {
    Promise.all([
      api.get('/admin/exams'),
      api.get('/admin/class-list')
    ]).then(([exRes, clRes]) => {
      setExams(exRes.data.exams || []);
      setStudents(clRes.data.students || []);
    }).catch(() => {}).finally(() => setFetching(false));
  }, []);

  const grades = [...new Set(students.map((s) => s.grade))].sort((a, b) => a - b);
  const sections = [...new Set(students.filter((s) => !grade || s.grade === Number(grade)).map((s) => s.section))].sort();

  const generate = async () => {
    if (!selectedExam || !grade || !section) return;
    setPrintLoading(true);
    try {
      const res = await api.get(`/admin/exams/${selectedExam}/results`);
      const allResults = res.data.results || [];
      const gradeNum = Number(grade);
      const filtered = allResults.filter((r) => {
        const st = students.find((s) => s.studentId === r.student || s.studentId === r.studentId);
        return st && st.grade === gradeNum && st.section === section;
      });
      setResults(filtered);
      setExamTitle(res.data.exam?.title || 'Exam');
    } catch { /* handled by empty state */ } finally { setPrintLoading(false); }
  };

  const handlePrint = () => { window.print(); };

  return (
    <div className="exam-ov-page">
      <header className="exam-ov-hero">
        <div className="exam-ov-hero__content">
          <span className="exam-ov-kicker">Command Center</span>
          <h1 className="exam-ov-hero__title">Exam Proctoring &amp; Class Results</h1>
          <p className="exam-ov-hero__subtitle">
            Live invigilation with instant violation alerts and camera evidence, plus clean class-wide result printing — one workspace for exam day.
          </p>
          <div className="exam-ov-hero__meta">
            <div className="exam-ov-meta-pill">
              <span className="exam-ov-meta-pill__label">Mode</span>
              <span className="exam-ov-meta-pill__value">Live monitoring &amp; results</span>
            </div>
            {liveExamId && (
              <div className="exam-ov-meta-pill">
                <span className="exam-ov-meta-pill__label">Board</span>
                <span className="exam-ov-meta-pill__value">Auto-refresh + realtime alerts</span>
              </div>
            )}
          </div>
        </div>
        <div className="exam-ov-actions">
          <Link to={`${base}/exams`} className="exam-ov-btn"><Icon name="arrowLeft" size={14} /> Back to Exams</Link>
          {tab === 'print' && results.length > 0 && (
            <button type="button" className="exam-ov-btn" onClick={handlePrint}>
              <Icon name="printer" size={14} /> Print Class Sheet
            </button>
          )}
        </div>
      </header>

      <nav className="exam-ov-tabs" aria-label="Exam command center views">
        <button
          type="button"
          className={`exam-ov-tab ${tab === 'live' ? 'is-active' : ''}`}
          onClick={() => setTab('live')}
        >
          <Icon name="activity" size={14} /> Live Proctoring
        </button>
        <button
          type="button"
          className={`exam-ov-tab ${tab === 'print' ? 'is-active' : ''}`}
          onClick={() => setTab('print')}
        >
          <Icon name="printer" size={14} /> Print Class Results
        </button>
      </nav>

      {tab === 'live' && (
        <ExamMonitor
          examId={liveExamId}
          exams={exams}
          examsLoading={fetching}
          onExamChange={examId ? undefined : setLiveExamId}
        />
      )}

      {tab === 'print' && (
        <>
          <section className="exam-ov-panel">
            <header className="exam-ov-panel__header">
              <div>
                <h2 className="exam-ov-panel__title">Generate Class Results Sheet</h2>
                <p className="exam-ov-panel__subtitle">Select exam, grade and section to create a clean printable report</p>
              </div>
            </header>
            <div style={{ padding: '20px 26px', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}>
              <div className="exam-ov-filter">
                <span className="exam-ov-filter__label">Exam</span>
                <select className="exam-ov-filter__select" value={selectedExam} onChange={(e) => setSelectedExam(e.target.value)}>
                  <option value="">Select Exam</option>
                  {exams.map((ex) => <option key={ex._id} value={ex._id}>{ex.title}</option>)}
                </select>
              </div>
              <div className="exam-ov-filter">
                <span className="exam-ov-filter__label">Grade</span>
                <select className="exam-ov-filter__select" value={grade} onChange={(e) => { setGrade(e.target.value); setSection(''); }}>
                  <option value="">All Grades</option>
                  {grades.map((g) => <option key={g} value={g}>Grade {g}</option>)}
                </select>
              </div>
              <div className="exam-ov-filter">
                <span className="exam-ov-filter__label">Section</span>
                <select className="exam-ov-filter__select" value={section} onChange={(e) => setSection(e.target.value)}>
                  <option value="">All Sections</option>
                  {sections.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <button type="button" className="exam-ov-btn" onClick={generate} disabled={printLoading || !selectedExam || !grade || !section}>
                <Icon name="search" size={14} /> {printLoading ? 'Generating...' : 'Generate Sheet'}
              </button>
            </div>
          </section>

          {results.length > 0 && (
            <section className="exam-ov-panel print-area" style={{ background: '#fff', color: '#111', border: 'none', boxShadow: 'none' }}>
              <div style={{ padding: '40px', textAlign: 'center' }}>
                <h2 style={{ color: '#111', fontSize: 28, fontWeight: 800, margin: 0 }}>{authSession?.school_name || 'EduOS'}</h2>
                <p style={{ color: '#444', fontSize: 16, marginTop: 8 }}>{examTitle} — Grade {grade} {section}</p>
                <p style={{ color: '#666', fontSize: 13, marginTop: 4 }}>Generated on {new Date().toLocaleDateString()}</p>
              </div>
              <div style={{ padding: '0 40px 40px' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#f8f9fa' }}>
                      <th style={{ textAlign: 'left', padding: '12px 16px', border: '1px solid #dee2e6', color: '#111', fontSize: 13 }}>#</th>
                      <th style={{ textAlign: 'left', padding: '12px 16px', border: '1px solid #dee2e6', color: '#111', fontSize: 13 }}>Student Name</th>
                      <th style={{ textAlign: 'left', padding: '12px 16px', border: '1px solid #dee2e6', color: '#111', fontSize: 13 }}>Student ID</th>
                      <th style={{ textAlign: 'center', padding: '12px 16px', border: '1px solid #dee2e6', color: '#111', fontSize: 13 }}>Score (%)</th>
                      <th style={{ textAlign: 'center', padding: '12px 16px', border: '1px solid #dee2e6', color: '#111', fontSize: 13 }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {results.map((r, i) => {
                      const st = students.find((s) => s.studentId === r.student || s.studentId === r.studentId);
                      const pct = r.score != null ? Math.round(r.score) : (r.session?.score != null ? Math.round(r.session.score) : '—');
                      return (
                        <tr key={i}>
                          <td style={{ padding: '10px 16px', border: '1px solid #dee2e6', color: '#111' }}>{i + 1}</td>
                          <td style={{ padding: '10px 16px', border: '1px solid #dee2e6', color: '#111', fontWeight: 600 }}>{st ? `${st.firstName} ${st.lastName}` : r.studentName || r.name || '—'}</td>
                          <td style={{ padding: '10px 16px', border: '1px solid #dee2e6', color: '#111' }}>{r.student || r.studentId}</td>
                          <td style={{ padding: '10px 16px', border: '1px solid #dee2e6', color: '#111', textAlign: 'center', fontWeight: 700 }}>{pct}%</td>
                          <td style={{ padding: '10px 16px', border: '1px solid #dee2e6', color: '#111', textAlign: 'center' }}>{r.status || 'Submitted'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {results.length === 0 && !printLoading && selectedExam && grade && section && (
            <div className="exam-ov-panel"><div className="exam-ov-empty">No results found for this selection.</div></div>
          )}
        </>
      )}

      <style>{`
        @media print {
          .exam-ov-hero, .exam-ov-tabs, .exam-ov-actions, .no-print { display: none !important; }
          .exam-ov-page { gap: 0; }
          .exam-ov-panel { border: none !important; box-shadow: none !important; background: #fff !important; }
          .print-area { display: block !important; }
          body { background: #fff !important; }
        }
      `}</style>
    </div>
  );
}

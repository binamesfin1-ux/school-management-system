import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import '../pages.css';

export default function PrintClassResults() {
  const { session } = useAuth();
  const [exams, setExams] = useState([]);
  const [students, setStudents] = useState([]);
  const [selectedExam, setSelectedExam] = useState('');
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [results, setResults] = useState([]);
  const [examTitle, setExamTitle] = useState('');
  const [loading, setLoading] = useState(false);
  const [fetching, setFetching] = useState(true);

  useEffect(() => {
    Promise.all([
      api.get('/admin/exams'),
      api.get('/admin/class-list')
    ]).then(([exRes, clRes]) => {
      setExams(exRes.data.exams || []);
      setStudents(clRes.data.students || []);
    }).catch(() => {}).finally(() => setFetching(false));
  }, []);

  const grades = [...new Set(students.map(s => s.grade))].sort((a, b) => a - b);
  const sections = [...new Set(students.filter(s => !grade || s.grade === Number(grade)).map(s => s.section))].sort();

  const generate = async () => {
    if (!selectedExam || !grade || !section) return;
    setLoading(true);
    try {
      const res = await api.get(`/admin/exams/${selectedExam}/results`);
      const allResults = res.data.results || [];
      const gradeNum = Number(grade);
      const filtered = allResults.filter(r => {
        const st = students.find(s => s.studentId === r.student);
        return st && st.grade === gradeNum && st.section === section;
      });
      setResults(filtered);
      setExamTitle(res.data.exam?.title || 'Exam');
    } catch {} finally { setLoading(false); }
  };

  const handlePrint = () => { window.print(); };

  if (fetching) return <div className="spinner" />;

  return (
    <div className="page">
      <h1 className="page-title">Print Class Results</h1>

      <div className="glass panel mb-4 no-print">
        <div className="filters">
          <select value={selectedExam} onChange={e => setSelectedExam(e.target.value)} required>
            <option value="">Select Exam</option>
            {exams.map(ex => <option key={ex._id} value={ex._id}>{ex.title}</option>)}
          </select>
          <select value={grade} onChange={e => { setGrade(e.target.value); setSection(''); }} required>
            <option value="">Grade</option>
            {grades.map(g => <option key={g} value={g}>Grade {g}</option>)}
          </select>
          <select value={section} onChange={e => setSection(e.target.value)} required>
            <option value="">Section</option>
            {sections.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className="btn btn-primary" onClick={generate} disabled={loading || !selectedExam || !grade || !section}>
            {loading ? 'Loading...' : 'Generate'}
          </button>
          {results.length > 0 && (
            <button className="btn btn-outline" onClick={handlePrint}>Print</button>
          )}
        </div>
      </div>

      {results.length > 0 && (
        <div className="glass panel print-area" style={{ background: '#fff', color: '#111' }}>
          <div style={{ textAlign: 'center', marginBottom: 20 }}>
            <h2 style={{ color: '#111', fontSize: 20, fontWeight: 700 }}>{session?.school_name || 'EduOS'}</h2>
            <p style={{ color: '#555', fontSize: 14 }}>{examTitle} — Grade {grade} {section}</p>
          </div>
          <table className="data-table" style={{ color: '#111' }}>
            <thead>
              <tr>
                <th style={{ color: '#555' }}>Student Name</th>
                <th style={{ color: '#555' }}>Student ID</th>
                <th style={{ color: '#555' }}>Score (%)</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r, i) => {
                const st = students.find(s => s.studentId === r.student);
                const pct = r.student?.maxMarks ? Math.round((r.session.score / r.student.maxMarks) * 100) : r.session.score;
                return (
                  <tr key={i}>
                    <td>{st ? `${st.firstName} ${st.lastName}` : r.name || '—'}</td>
                    <td>{r.student}</td>
                    <td>{pct}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {results.length === 0 && !loading && selectedExam && grade && section && (
        <div className="glass panel empty">No results found for this selection.</div>
      )}

      <style>{`
        @media print {
          .no-print { display: none !important; }
          .print-area { background: #fff !important; box-shadow: none !important; border: none !important; }
          .print-area * { color: #111 !important; background: #fff !important; }
          body { background: #fff !important; }
        }
      `}</style>
    </div>
  );
}

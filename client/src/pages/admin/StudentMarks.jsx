import React, { useState, useEffect } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useRoleFlags } from '../../utils/portal';
import api from '../../api';
import '../pages.css';

export default function AdminStudentMarks() {
  const { id } = useParams();
  const { isDirector, isRegistrar, base } = useRoleFlags();
  const navigate = useNavigate();
  const [student, setStudent] = useState(null);
  const [subjects, setSubjects] = useState([]);
  const [marks, setMarks] = useState({});
  const [markMeta, setMarkMeta] = useState({});
  const [autoBySemester, setAutoBySemester] = useState({});
  const [academicYear, setAcademicYear] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    api.get(`/admin/students/${id}/marks`)
      .then((res) => {
        const data = res.data;
        setStudent(data.student);
        setSubjects(data.subjects || []);
        setAcademicYear(data.student?.academic_year || data.student?.academicYear || new Date().getFullYear().toString());
        const markMap = {};
        const metaMap = {};
        (data.marks || []).forEach((m) => {
          const key = `${m.subjectId}-${m.semester}`;
          markMap[key] = m.manualScore ?? m.score ?? '';
          metaMap[key] = { examScore: m.examScore, scoreSource: m.scoreSource, contributors: m.examContributors || [] };
        });
        setMarks(markMap);
        setMarkMeta(metaMap);
        setAutoBySemester(data.autoBySemester || {});
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [id]);

  const handleScoreChange = (subjectId, semester, value) => {
    const key = `${subjectId}-${semester}`;
    setMarks((prev) => ({ ...prev, [key]: value }));
  };

  const handleSave = async () => {
    setSaving(true);
    setMsg('');
    try {
      for (const subject of subjects) {
        for (const sem of [1, 2]) {
          const key = `${subject._id}-${sem}`;
          const score = marks[key];
          if (score !== undefined && score !== '') {
            await api.post(`/admin/students/${id}/marks`, {
              subjectId: subject._id,
              semester: sem,
              academicYear,
              score: Number(score)
            });
          }
        }
      }
      setMsg('Marks saved successfully.');
    } catch (err) {
      setMsg(err.response?.data?.error || 'Failed to save marks.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="page"><div className="spinner" /></div>;

  return (
    <div className="page fade-in">
      <div className="page-head">
        <div>
          <h2 className="page-title" style={{ marginBottom: 4 }}>Marks — {student?.first_name || student?.firstName} {student?.last_name || student?.lastName}</h2>
          <div className="text-muted" style={{ fontSize: 13 }}>Grade {student?.grade || student?.grade_level} {student?.section ? `- ${student.section}` : ''}</div>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-ghost btn-sm" onClick={() => navigate(`${base}/students`)}>← Back</button>
          {!isDirector && !isRegistrar && <button className="btn btn-primary btn-sm" onClick={handleSave} disabled={saving}>{saving ? 'Saving...' : 'Save All'}</button>}
        </div>
      </div>

      {isDirector && (
        <div className="glass panel mb-4" style={{ borderColor: 'var(--accent)' }}>
          <div className="text-muted" style={{ fontSize: 13 }}>You're viewing this student's marks read-only. Only teachers can enter or edit marks.</div>
        </div>
      )}

      <div className="glass panel mb-4" style={{ maxWidth: 320 }}>
        <label style={{ fontSize: 13, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>Academic Year</label>
        <input value={academicYear} onChange={(e) => setAcademicYear(e.target.value)} />
      </div>

      {subjects.length === 0 ? (
        <div className="glass panel empty">No subjects found for this student.</div>
      ) : (
        <div className="glass panel">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Subject</th>
                  <th>Semester 1</th>
                  <th>Semester 2</th>
                </tr>
              </thead>
              <tbody>
                {subjects.map((subj) => {
                    const renderCell = (sem) => {
                      const key = `${subj._id}-${sem}`;
                      const meta = markMeta[key];
                      const auto = (autoBySemester[sem] || []).find((a) => a.subjectId === subj._id);
                      return (
                        <>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.01"
                            style={{ width: 100 }}
                            readOnly={isDirector}
                            value={marks[key] ?? ''}
                            onChange={(e) => handleScoreChange(subj._id, sem, e.target.value)}
                            title={
                              meta?.scoreSource === 'exam'
                                ? `Auto-calculated from exams (${meta.examScore}). Type a value to override.`
                                : auto?.autoCalculated
                                  ? 'Auto-calculated from exams. Manual entry is optional.'
                                  : ''
                            }
                          />
                          {meta?.scoreSource === 'exam' && (
                            <div style={{ fontSize: 10, color: 'var(--accent)', marginTop: 2 }}>from exam</div>
                          )}
                        </>
                      );
                    };
                    return (
                      <tr key={subj._id}>
                        <td style={{ fontWeight: 600 }}>{subj.name}</td>
                        <td>{renderCell(1)}</td>
                        <td>{renderCell(2)}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {msg && (
        <div className="mt-3" style={{ color: msg.includes('success') ? 'var(--accent)' : 'var(--danger)', fontSize: 14 }}>
          {msg}
        </div>
      )}
    </div>
  );
}

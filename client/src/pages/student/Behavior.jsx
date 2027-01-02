import { useState, useEffect } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import '../pages.css';

export default function Behavior() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/student/profile')
      .then((res) => setData(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="page"><div className="spinner" /></div>;

  const student = data?.student || {};
  const score = student.behaviorScore ?? null;
  const risk = (student.riskLevel || 'safe').toLowerCase();

  const riskColor = {
    safe: '#10b981',
    watch: '#f59e0b',
    high: '#f97316',
    critical: '#ef4444'
  }[risk] || '#10b981';

  const riskLabel = {
    safe: 'Safe',
    watch: 'Watch',
    high: 'High Risk',
    critical: 'Critical'
  }[risk] || 'Safe';

  const circumference = 2 * Math.PI * 80;
  const offset = score != null ? circumference - (score / 100) * circumference : circumference;

  return (
    <div className="page fade-in">
      <h2 className="page-title">Behavior Score</h2>

      <div className="grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 24 }}>
        <div className="glass card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: 40 }}>
          <svg width="200" height="200" viewBox="0 0 200 200">
            <circle cx="100" cy="100" r="80" fill="none" stroke="rgba(255,255,255,.08)" strokeWidth="14" />
            <circle
              cx="100" cy="100" r="80" fill="none"
              stroke={riskColor}
              strokeWidth="14"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              transform="rotate(-90 100 100)"
              style={{ transition: 'stroke-dashoffset 1s ease' }}
            />
            <text x="100" y="92" textAnchor="middle" fill="var(--text-main)" fontSize="36" fontWeight="800" fontFamily="IBM Plex Sans">
              {score != null ? score : '--'}
            </text>
            <text x="100" y="118" textAnchor="middle" fill="var(--text-muted)" fontSize="14">
              / 100
            </text>
          </svg>
          <div style={{ marginTop: 16, fontSize: 16, fontWeight: 700, color: riskColor, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="shield" size={16} />
            {riskLabel}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div className="glass card">
            <div className="panel-title">What Affects Your Score</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {[
                { icon: 'chat', title: 'Flagged Chat', range: '-5 to -10', color: 'var(--danger)' },
                { icon: 'alertTriangle', title: 'Exam Violations', range: '-5 to -40', color: 'var(--danger)' },
                { icon: 'alertCircle', title: 'Warnings', range: '-5', color: 'var(--amber)' },
                { icon: 'checkCircle', title: 'Good Behavior', range: '+0 to +10', color: 'var(--accent)' },
              ].map((item, i) => (
                <div key={i} className="flex items-center gap-3" style={{ padding: '10px 14px', borderRadius: 12, background: 'rgba(255,255,255,.03)', border: '1px solid var(--card-border)' }}>
                  <Icon name={item.icon} size={20} color={item.color} />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 14, fontWeight: 600 }}>{item.title}</div>
                    <div style={{ fontSize: 12, color: item.color, fontWeight: 600 }}>{item.range}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="glass card" style={{ padding: 16, fontSize: 13, color: 'var(--text-muted)' }}>
            Your behavior score starts at 100 and may decrease due to violations.
            Maintaining good behavior ensures full access to all platform features.
          </div>
        </div>
      </div>
    </div>
  );
}

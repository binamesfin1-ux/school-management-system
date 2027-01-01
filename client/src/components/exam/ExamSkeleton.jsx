// The first-paint skeleton. It mirrors the real layout (hero, stat strip, tab
// bar, card grid) so the page does not jump when the data lands.
export default function ExamSkeleton() {
  return (
    <div className="page fade-in exam-page" role="status" aria-live="polite">
      <div className="exam-hero exam-sk exam-sk-hero" />
      <div className="exam-stat-grid">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="exam-sk exam-sk-stat" />
        ))}
      </div>
      <div className="exam-card-grid">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="exam-sk exam-sk-card" />
        ))}
      </div>
      <span className="exam-sr-only">Loading your exam center</span>
    </div>
  );
}

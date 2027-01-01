import ScheduleRowCard from './ScheduleRowCard';
import { groupUpcoming } from './timetableUtils';

// Upcoming view: only future papers, grouped by how soon they are. Empty groups
// are dropped, so the view is never a wall of "no exams" headings.
export default function ScheduleUpcoming({ rows, now, conflicts, onSelect }) {
  const groups = groupUpcoming(rows, now);
  if (groups.length === 0) {
    return (
      <div className="glass card">
        <p className="text-muted" style={{ margin: 0, fontSize: 13 }}>
          Nothing upcoming in the current filters. Past papers live in the List or Calendar view.
        </p>
      </div>
    );
  }
  return (
    <div>
      {groups.map((group) => (
        <section key={group.key} className="exam-upcoming-group">
          <div className="exam-upcoming-head">
            <strong>{group.label}</strong>
            <span className="exam-upcoming-count">{group.rows.length}</span>
          </div>
          <div className="exam-upcoming-list">
            {group.rows.map((row) => (
              <ScheduleRowCard
                key={row._id}
                row={row}
                now={now}
                conflict={conflicts.has(String(row._id))}
                onSelect={onSelect}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

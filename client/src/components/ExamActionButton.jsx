import { Link } from 'react-router-dom';
import { examAction } from '../utils/exam';

const VARIANT = {
  start: 'btn-success',
  resume: 'btn-amber',
  result: 'btn-primary',
  awaiting: 'btn-outline',
  scheduled: 'btn-outline',
  notopen: 'btn-outline',
  closed: 'btn-outline'
};

// The one button a student presses for an exam. `item` is the enriched exam
// payload ({ exam, session, resultsReleased }) from the server.
export default function ExamActionButton({ item, now, block = true }) {
  const action = examAction(item, now);
  const cls = `btn ${VARIANT[action.kind] || 'btn-outline'} btn-sm${block ? ' btn-block' : ''}`;
  if (action.disabled || !action.to) {
    return <button className={cls} disabled>{action.label}</button>;
  }
  return <Link to={action.to} className={cls}>{action.label}</Link>;
}
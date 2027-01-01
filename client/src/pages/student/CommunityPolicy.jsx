import { Link } from 'react-router-dom';
import Icon from '../../components/Icon';
import '../../pages/pages.css';
import './communityPolicy.css';

// Student-facing community policy. This page describes the same rules the
// server enforces and the same human-review process the Chat Monitor records.
// It deliberately avoids promising automatic punishment: a report creates a
// case, and a person decides what, if anything, is proportionate.
export default function CommunityPolicy() {
  return (
    <div className="page cp-page">
      <header className="cp-hero">
        <div className="cp-hero-mark"><Icon name="shield" size={24} /></div>
        <p className="cp-eyebrow">Student community</p>
        <h1>Community guidelines</h1>
        <p>
          Connect is a place to collaborate with classmates and reach your teachers. These guidelines
          explain what is expected, how reports work, and the limits of automated review. Your school’s
          own code of conduct also applies.
        </p>
        <div className="cp-hero-actions">
          <Link to="/student/chat" className="btn btn-primary"><Icon name="chat" size={15} /> Back to Connect</Link>
          <Link to="/student/dashboard" className="btn btn-ghost">Student dashboard</Link>
        </div>
      </header>

      <div className="cp-grid">
        <section className="cp-card">
          <h2><Icon name="users" size={17} /> Treat people with respect</h2>
          <ul className="cp-list">
            <li>Disagree with ideas without attacking the person.</li>
            <li>Ask before sharing someone else’s photo, message or personal information.</li>
            <li>If someone asks you to stop messaging them, stop.</li>
            <li>Keep conversations relevant to school life and learning.</li>
            <li>Use the language your school has agreed for class communication. Connect currently sends and reviews messages in English.</li>
          </ul>
        </section>

        <section className="cp-card">
          <h2><Icon name="alertTriangle" size={17} /> What is not allowed</h2>
          <ul className="cp-list cp-prohibited">
            <li>Bullying, repeated insults, intimidation or exclusion.</li>
            <li>Threats, encouragement of self-harm, or violent content.</li>
            <li>Hate speech, discrimination or targeted hostility.</li>
            <li>Unwanted sexual requests, pressure or explicit material.</li>
            <li>Sharing private information without permission.</li>
            <li>Spam, impersonation, phishing or misleading links.</li>
            <li>Sharing exam answers or encouraging academic dishonesty.</li>
          </ul>
        </section>

        <section className="cp-card cp-card-wide">
          <h2><Icon name="clipboard" size={17} /> How a report is handled</h2>
          <div className="cp-steps">
            <div className="cp-step">
              <span>1</span>
              <div><b>You report a specific message</b><p>Use the Report action in a direct student conversation. Your identity is not shown to the other student.</p></div>
            </div>
            <div className="cp-step">
              <span>2</span>
              <div><b>A trained reviewer looks at the context</b><p>The reviewer sees the reported message and a small window around it — not your whole conversation history. Reviewer notes stay inside the safety workspace.</p></div>
            </div>
            <div className="cp-step">
              <span>3</span>
              <div><b>A person decides what is proportionate</b><p>The reviewer may dismiss the case, send an educational reminder, restrict messaging for a short period, or escalate. Every decision is recorded with a reason.</p></div>
            </div>
            <div className="cp-step">
              <span>4</span>
              <div><b>You are not told who reported you</b><p>Reporters remain confidential to the review team. If there is an immediate risk of harm, the school follows its safeguarding procedure.</p></div>
            </div>
          </div>
        </section>

        <section className="cp-card">
          <h2><Icon name="shield" size={17} /> Automated review is advisory</h2>
          <p>
            Transparent rules may detect a clear threat or unusually high message volume. BnexusAI may
            suggest that a message needs a closer look. These signals only open a case for a human.
          </p>
          <p>
            Automation never suspends your account, changes your grades, sends a disciplinary warning,
            or decides that you broke a rule. A reviewer must take any action explicitly.
          </p>
        </section>

        <section className="cp-card">
          <h2><Icon name="lock" size={17} /> Privacy and retention</h2>
          <p>
            The safety monitor covers <strong>direct conversations between two students</strong> only.
            Group chats, channels and mixed student–teacher conversations are outside it.
          </p>
          <p>
            Reviews use the reported message and a limited surrounding context. Case records, decisions
            and audit history are retained for school recordkeeping under the school’s policy. Access is
            restricted to authorized reviewers.
          </p>
        </section>

        <section className="cp-card cp-card-wide">
          <div className="cp-note">
            <Icon name="info" size={16} />
            <span>
              If you or someone else is in immediate danger, contact a trusted adult, a teacher or local
              emergency services. A Connect report is reviewed by school staff but is not an emergency line.
            </span>
          </div>
        </section>
      </div>

      <footer className="cp-footer">
        <small>These guidelines describe how EduOS supports your school’s community policy. They are not a substitute for the school’s own rules or local law.</small>
        <Link to="/student/chat" className="btn btn-outline btn-sm">Return to Connect</Link>
      </footer>
    </div>
  );
}

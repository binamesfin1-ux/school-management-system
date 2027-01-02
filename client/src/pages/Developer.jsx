import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import BrandMark from '../components/BrandMark';
import Icon from '../components/Icon';
import './landing.css';
import './developer.css';

const technologies = [
  { name: 'React', icon: 'monitor' },
  { name: 'JavaScript', icon: 'code' },
  { name: 'Node.js', icon: 'server' },
  { name: 'Express', icon: 'activity' },
  { name: 'MongoDB', icon: 'database' }
];

const stats = [
  { value: '3+', label: 'Years building', note: 'Learning by shipping real work' },
  { value: '10+', label: 'Projects explored', note: 'Small experiments to full systems' },
  { value: '2', label: 'Flagship products', note: 'EduOS and BnexusAI' },
  { value: '1', label: 'Guiding principle', note: 'Make it genuinely useful' }
];

const principles = [
  {
    icon: 'sparkles',
    title: 'Useful before impressive',
    body: 'Start with the real workflow, remove the friction, then make the experience feel effortless.'
  },
  {
    icon: 'layers',
    title: 'One source of truth',
    body: 'A number, a record or a decision should mean the same thing to every person who sees it.'
  },
  {
    icon: 'lock',
    title: 'Access with intent',
    body: 'The right people get the right view. Boundaries are designed into the system, not hidden in the menu.'
  }
];

const projects = [
  {
    number: '01',
    title: 'EduOS',
    type: 'School management platform',
    description: 'A full-featured school result management system built around real academic workflows, from curriculum and exams to report cards and family communication.',
    points: ['Multi-school operations', 'Marks, exams and report cards', 'Role-scoped workspaces'],
    tags: ['React', 'Node.js', 'MongoDB'],
    icon: 'layers'
  },
  {
    number: '02',
    title: 'BnexusAI Assistant',
    type: 'AI assistant',
    description: 'A customized AI assistant powered by local Ollama models, designed around memory, personalization and a focused conversational experience.',
    points: ['Local model workflows', 'Memory and personalization', 'Purpose-built assistant'],
    tags: ['Ollama', 'AI', 'JavaScript'],
    icon: 'bot'
  },
  {
    number: '03',
    title: 'Restaurant Website',
    type: 'Responsive web experience',
    description: 'A modern restaurant web application that presents the menu and reservations in a clear, responsive experience across screen sizes.',
    points: ['Menu presentation', 'Reservation flow', 'Responsive layout'],
    tags: ['React', 'CSS', 'UI'],
    icon: 'utensils'
  }
];

const timeline = [
  {
    year: '2020',
    title: 'The starting point',
    body: 'Began the programming journey with web fundamentals and the first lines of HTML, CSS and JavaScript.'
  },
  {
    year: '2022',
    title: 'From pages to products',
    body: 'Built the first full-stack web applications, connecting interfaces to real data, APIs and server logic.'
  },
  {
    year: '2026',
    title: 'Building with purpose',
    body: 'Created EduOS and BnexusAI as a student at Nejo Ifa Boru, turning everyday problems into working software.'
  }
];

const revealSelector = '[data-dv-reveal]';

export default function Developer() {
  useEffect(() => {
    const elements = document.querySelectorAll(revealSelector);
    if (!elements.length) return;

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      elements.forEach((element) => element.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -32px 0px' });

    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="landing dv-page">
      <div className="dv-aurora" aria-hidden="true">
        <span className="dv-orb dv-orb-a" />
        <span className="dv-orb dv-orb-b" />
        <span className="dv-orb dv-orb-c" />
        <span className="dv-grid" />
      </div>

      <nav className="landing-nav dv-nav">
        <div className="container nav-inner">
          <Link to="/welcome" className="nav-brand" aria-label="EduOS One home">
            <BrandMark size={22} />
            <span className="brand-grad">EduOS One</span>
          </Link>
          <div className="nav-cta">
            <Link to="/welcome#contact" className="btn btn-ghost dv-nav-link">Contact</Link>
            <Link to="/welcome" className="btn btn-outline">← Back to EduOS</Link>
          </div>
        </div>
      </nav>

      <header className="dv-hero">
        <div className="container dv-hero-grid">
          <div className="dv-hero-copy">
            <span className="dv-eyebrow"><span className="dv-eyebrow-dot" /> Developer profile</span>
            <h1 className="dv-title">
              Biniam <span className="grad-hl">Mesfin</span>
            </h1>
            <p className="dv-role">Student developer · Creator of EduOS &amp; BnexusAI</p>
            <p className="dv-bio">
              I build practical software for real school workflows — systems with one source of
              truth, clear boundaries and calm interfaces. My work sits between product thinking
              and full-stack engineering, with a focus on making complicated work feel simple.
            </p>

            <div className="dv-hero-meta">
              <span><Icon name="pin" size={15} /> Nejo, Oromia, Ethiopia</span>
              <span><Icon name="grad" size={15} /> Student at Nejo Ifa Boru</span>
              <span><Icon name="sparkles" size={15} /> Product &amp; full-stack development</span>
            </div>

            <div className="dv-hero-actions">
              <a href="mailto:binamesfin1@gmail.com" className="btn btn-primary btn-lg">
                <Icon name="mail" size={17} /> Email Biniam
              </a>
              <a href="#featured-work" className="btn btn-outline btn-lg">
                View featured work <Icon name="chevronDown" size={16} />
              </a>
            </div>
          </div>

          <div className="dv-portrait-wrap">
            <span className="dv-float dv-float-a"><Icon name="sparkles" size={14} /> Building useful software</span>
            <span className="dv-float dv-float-b"><Icon name="layers" size={14} /> EduOS · BnexusAI</span>

            <article className="dv-portrait-card">
              <div className="dv-avatar-ring">
                <div className="dv-avatar">BM</div>
              </div>
              <span className="dv-status"><span /> Building with purpose</span>
              <h2>Biniam Mesfin</h2>
              <p>Student developer &amp; product builder</p>

              <div className="dv-portrait-list">
                <span><Icon name="building" size={15} /> Nejo Ifa Boru</span>
                <span><Icon name="pin" size={15} /> Oromia, Ethiopia</span>
                <a href="mailto:binamesfin1@gmail.com"><Icon name="mail" size={15} /> binamesfin1@gmail.com</a>
              </div>

              <div className="dv-portrait-foot">
                <span>EduOS</span>
                <span>BnexusAI</span>
                <span>2026</span>
              </div>
            </article>
          </div>
        </div>
      </header>

      <section className="container dv-stats" aria-label="Profile at a glance">
        {stats.map((stat, index) => (
          <article className="dv-stat" key={stat.label} data-dv-reveal style={{ '--dv-delay': `${index * 0.06}s` }}>
            <span className="dv-stat-value">{stat.value}</span>
            <span className="dv-stat-label">{stat.label}</span>
            <span className="dv-stat-note">{stat.note}</span>
          </article>
        ))}
      </section>

      <section className="dv-section" id="about">
        <div className="container dv-split">
          <div className="dv-section-copy" data-dv-reveal>
            <span className="dv-eyebrow">About</span>
            <h2 className="dv-section-title">A developer shaped by real problems.</h2>
            <p>
              EduOS began with a simple observation: schools can have plenty of effort and still
              lose track of the truth. Marks live in different places, corrections happen through
              phone calls, and the people who need answers cannot always see the record for
              themselves.
            </p>
            <p>
              I build from that friction point. Whether it is a result management platform or an
              AI assistant, the goal is the same: make the system understandable, keep the
              important details intact, and give people confidence in what they are looking at.
            </p>
            <a className="dv-text-link" href="#featured-work">
              See how that shows up in the work <Icon name="chevronRight" size={14} />
            </a>
          </div>

          <div className="dv-principles" data-dv-reveal style={{ '--dv-delay': '.08s' }}>
            {principles.map((principle) => (
              <article className="dv-principle" key={principle.title}>
                <span className="dv-principle-icon"><Icon name={principle.icon} size={18} /></span>
                <div>
                  <h3>{principle.title}</h3>
                  <p>{principle.body}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="dv-section dv-section-tint" id="toolkit">
        <div className="container">
          <div className="dv-section-head" data-dv-reveal>
            <span className="dv-eyebrow">Toolkit</span>
            <h2 className="dv-section-title">The tools behind the work.</h2>
            <p className="dv-section-lede">
              Technologies used to design, build and ship the products on this page.
            </p>
          </div>

          <div className="dv-toolkit" data-dv-reveal>
            {technologies.map((technology, index) => (
              <div className="dv-tool" key={technology.name} style={{ '--dv-delay': `${index * 0.04}s` }}>
                <span className="dv-tool-icon"><Icon name={technology.icon} size={20} /></span>
                <span>{technology.name}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="dv-section" id="featured-work">
        <div className="container">
          <div className="dv-section-head" data-dv-reveal>
            <span className="dv-eyebrow">Featured work</span>
            <h2 className="dv-section-title">Products built around a real need.</h2>
            <p className="dv-section-lede">
              Selected projects that show the range of the work — from school operations to AI and
              the web.
            </p>
          </div>

          <div className="dv-project-grid">
            {projects.map((project, index) => (
              <article
                className="dv-project"
                key={project.title}
                data-dv-reveal
                style={{ '--dv-delay': `${index * 0.07}s` }}
              >
                <div className="dv-project-top">
                  <span className="dv-project-icon"><Icon name={project.icon} size={22} /></span>
                  <span className="dv-project-number">{project.number}</span>
                </div>
                <span className="dv-project-type">{project.type}</span>
                <h3>{project.title}</h3>
                <p>{project.description}</p>
                <ul>
                  {project.points.map((point) => (
                    <li key={point}><Icon name="check" size={13} /> {point}</li>
                  ))}
                </ul>
                <div className="dv-project-tags">
                  {project.tags.map((tag) => <span key={tag}>{tag}</span>)}
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="dv-section dv-section-tint" id="journey">
        <div className="container dv-journey-layout">
          <div className="dv-section-copy" data-dv-reveal>
            <span className="dv-eyebrow">Journey</span>
            <h2 className="dv-section-title">Learning by building, one step at a time.</h2>
            <p>
              The path has been steady: understand the fundamentals, connect them to real data,
              then keep raising the ambition of what the work can do.
            </p>
          </div>

          <ol className="dv-timeline">
            {timeline.map((item, index) => (
              <li
                className="dv-timeline-item"
                key={item.year}
                data-dv-reveal
                style={{ '--dv-delay': `${index * 0.08}s` }}
              >
                <span className="dv-timeline-year">{item.year}</span>
                <div className="dv-timeline-body">
                  <h3>{item.title}</h3>
                  <p>{item.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="dv-section" id="contact">
        <div className="container">
          <div className="dv-contact" data-dv-reveal>
            <div>
              <span className="dv-eyebrow">Contact</span>
              <h2 className="dv-section-title">Have a problem worth building for?</h2>
              <p>
                For collaboration, product questions or a conversation about EduOS and BnexusAI,
                send a note. A short, specific message is the fastest way to start.
              </p>
            </div>
            <div className="dv-contact-actions">
              <a href="mailto:binamesfin1@gmail.com" className="btn btn-primary btn-lg">
                <Icon name="mail" size={17} /> binamesfin1@gmail.com
              </a>
              <Link to="/welcome" className="btn btn-outline btn-lg">
                Explore EduOS <Icon name="chevronRight" size={16} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      <footer className="landing-footer dv-footer">
        <div className="container footer-inner">
          <span className="text-muted">© {new Date().getFullYear()} Biniam Mesfin · Designed and built with care.</span>
          <span><Link to="/welcome">← Back to EduOS</Link></span>
        </div>
      </footer>
    </div>
  );
}

// Cinematic orbital AI orb for the BnexusAI voice workspace.
//
// Pure CSS 3D: the core is a layered radial-gradient sphere, and each orbital
// ring is an SVG ellipse tilted in 3D and continuously rotating, with tiny
// particles sitting on the ring outline so they travel the orbit as the ring
// spins. Interaction state is conveyed by colour, speed, glow and extra wave
// rings through the `state` prop, and the microphone level (0..1) drives the
// core brightness while listening. Purely presentational and cheap — only
// transforms and opacity animate.
export default function VoiceOrb({ state = 'idle', level = 0 }) {
  return (
    <div className={`voice-orb orb-state-${state}`} style={{ '--voice-level': String(Math.max(0, Math.min(1, level))) }}>
      <div className="orb-stars" aria-hidden="true" />
      <div className="orb-scene">
        <div className="orb-wave orb-wave-1" aria-hidden="true" />
        <div className="orb-wave orb-wave-2" aria-hidden="true" />
        <div className="orb-core" aria-hidden="true">
          <div className="orb-core-lens" />
        </div>
        <OrbitingRing className="orb-ring orb-ring-1" color="cyan" tilt="rotateY(24deg) rotateX(6deg)" size="100" dur="22" rx="46" ry="22" particles={2} />
        <OrbitingRing className="orb-ring orb-ring-2" color="violet" tilt="rotateY(-40deg) rotateX(20deg)" size="91" dur="30" rx="44" ry="26" particles={3} reverse />
        <OrbitingRing className="orb-ring orb-ring-3" color="white" tilt="rotateY(78deg) rotateX(72deg)" size="78" dur="38" rx="45" ry="34" particles={2} reverse />
        <div className="orb-fade" aria-hidden="true" />
      </div>
    </div>
  );
}

function OrbitingRing({ className, color, tilt, size, dur, rx, ry, particles, reverse }) {
  const dots = [];
  for (let i = 0; i < particles; i++) {
    const a = (i / particles) * Math.PI * 2;
    dots.push(
      <span
        key={i}
        className="orb-p"
        style={{ left: `${50 + (rx / 2) * Math.cos(a)}%`, top: `${50 + (ry / 2) * Math.sin(a)}%` }}
      />
    );
  }
  return (
    <div
      className={`${className} orb-color-${color}`}
      style={{ '--size': `${size}%`, '--tilt': tilt, '--dur': `${dur}s` }}
    >
      <div className={`orb-ring-plane${reverse ? ' orb-ring-reverse' : ''}`}>
        <svg className="orb-el" viewBox="0 0 100 100" preserveAspectRatio="none">
          <ellipse cx="50" cy="50" rx={rx / 2} ry={ry / 2} fill="none" vectorEffect="non-scaling-stroke" />
        </svg>
        {dots}
      </div>
    </div>
  );
}
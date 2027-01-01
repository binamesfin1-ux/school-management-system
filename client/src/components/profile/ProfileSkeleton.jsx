export default function ProfileSkeleton() {
  return (
    <div className="pf-skeleton" aria-label="Loading profile" role="status">
      <div className="pf-skel pf-skel-hero" />
      <div className="pf-skel-row">
        <div className="pf-skel pf-skel-stat" />
        <div className="pf-skel pf-skel-stat" />
        <div className="pf-skel pf-skel-stat" />
        <div className="pf-skel pf-skel-stat" />
      </div>
      <div className="pf-skel-layout">
        <div className="pf-skel pf-skel-panel" />
        <div className="pf-skel pf-skel-side" />
      </div>
    </div>
  );
}

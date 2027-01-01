import { useEffect, useState } from 'react';
import api, { apiRequestUrl } from '../api';

// A private camera snapshot fetched with the invigilator's own session.
//
// Camera evidence is not a public /uploads URL, so a bare <img src> would be
// refused. Fetch it as a blob first, then show a thumbnail that opens the full
// still in a new tab. The blob URL is revoked when the row unmounts or refreshes.
export default function EvidenceThumb({
  url,
  alt = 'Camera evidence',
  width = 72,
  height = 54,
  buttonStyle = {}
}) {
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let objectUrl = '';
    let cancelled = false;
    if (!url) return undefined;
    setFailed(false);
    setSrc('');
    api.get(apiRequestUrl(url), { responseType: 'blob' })
      .then((res) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(res.data);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  if (!url) return null;
  if (failed) {
    return <span className="text-muted" style={{ fontSize: 11 }}>Evidence unavailable</span>;
  }
  if (!src) {
    return <span className="text-muted" style={{ fontSize: 11 }}>Loading evidence…</span>;
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Open camera evidence"
        style={{
          padding: 0, border: '1px solid rgba(148, 163, 184, .45)', borderRadius: 8,
          overflow: 'hidden', background: '#0f172a', cursor: 'zoom-in', lineHeight: 0,
          ...buttonStyle
        }}
      >
        <img src={src} alt={alt} style={{ width, height, objectFit: 'cover', display: 'block' }} />
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={alt}
          onClick={() => setOpen(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(2, 6, 23, .88)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24
          }}
        >
          <img
            src={src}
            alt={alt}
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: '92vw', maxHeight: '88vh', borderRadius: 10, boxShadow: '0 30px 80px rgba(0,0,0,.6)' }}
          />
        </div>
      )}
    </>
  );
}

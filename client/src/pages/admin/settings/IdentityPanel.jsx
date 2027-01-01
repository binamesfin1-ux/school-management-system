import { useEffect, useRef, useState } from 'react';
import api, { assetUrl } from '../../../api';
import Icon from '../../../components/Icon';
import ConfirmDialog from './ConfirmDialog';

const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
const MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const BRANDING_KEY = 'eduos.school-branding';

function announceBrandingChange() {
  try { localStorage.setItem(BRANDING_KEY, String(Date.now())); } catch { /* storage may be blocked */ }
}

function extensionOf(name) {
  const dot = String(name || '').lastIndexOf('.');
  return dot >= 0 ? String(name).slice(dot).toLowerCase() : '';
}

function validateLogoFile(file) {
  if (!file) return 'Choose a logo image first.';
  const extension = extensionOf(file.name);
  if (!EXTENSIONS.includes(extension)) {
    return 'Use a JPG, PNG or WebP image.';
  }
  if (file.type && !MIME_TYPES.includes(file.type)) {
    return 'The selected file is not a JPG, PNG or WebP image.';
  }
  if (file.size > MAX_LOGO_BYTES) {
    return 'The logo is larger than 5 MB. Choose a smaller image.';
  }
  return '';
}

function readableSize(bytes) {
  if (!bytes) return '0 KB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function IdentityPanel({ school, schoolLogo, setSession, onSaved }) {
  const [currentLogo, setCurrentLogo] = useState(schoolLogo || school?.logo || '');
  const [staged, setStaged] = useState(null);
  const [stagedError, setStagedError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const previewUrl = useRef('');
  const inputRef = useRef(null);

  useEffect(() => {
    setCurrentLogo(schoolLogo || school?.logo || '');
  }, [schoolLogo, school?.logo]);

  useEffect(() => () => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
  }, []);

  function clearStaged() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = '';
    setStaged(null);
    setStagedError('');
    setProgress(0);
    if (inputRef.current) inputRef.current.value = '';
  }

  function chooseFile(event) {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const error = validateLogoFile(file);
    setMessage(null);
    if (error) {
      setStagedError(error);
      return;
    }
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = URL.createObjectURL(file);
    setStaged({ file, preview: previewUrl.current });
    setStagedError('');
    setProgress(0);
  }

  async function uploadLogo() {
    if (!staged || uploading) return;
    setUploading(true);
    setProgress(0);
    setMessage(null);
    const form = new FormData();
    form.append('logo', staged.file);
    try {
      const response = await api.put('/admin/school-logo', form, {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (event) => {
          if (event.total) setProgress(Math.round((event.loaded / event.total) * 100));
        }
      });
      const logo = response.data.logo || '';
      setCurrentLogo(logo);
      setSession((previous) => (previous ? { ...previous, school_logo: logo } : previous));
      announceBrandingChange();
      setMessage({ type: 'success', text: 'School logo updated. Every workspace sidebar will use it.' });
      clearStaged();
      onSaved?.(response.data.savedAt, 'School identity');
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.response?.data?.error || 'The logo could not be uploaded. Your current logo is unchanged.'
      });
    } finally {
      setUploading(false);
      setProgress(0);
    }
  }

  async function removeLogo() {
    setRemoving(true);
    setMessage(null);
    try {
      const response = await api.delete('/admin/school-logo');
      setCurrentLogo('');
      setSession((previous) => (previous ? { ...previous, school_logo: '' } : previous));
      announceBrandingChange();
      setMessage({ type: 'success', text: 'School logo removed. The default EduOS mark is back.' });
      setConfirmRemove(false);
      onSaved?.(response.data.savedAt, 'School identity');
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.response?.data?.error || 'The logo could not be removed. It is still shown.'
      });
    } finally {
      setRemoving(false);
    }
  }

  const shownLogo = staged?.preview || (currentLogo ? assetUrl(currentLogo) : '');
  const busy = uploading || removing;

  return (
    <section className="set-section" aria-labelledby="set-identity-title">
      <header className="set-section-head">
        <div>
          <span className="set-eyebrow">Workspace branding</span>
          <h2 id="set-identity-title">School identity</h2>
          <p>The logo is shown in the sidebar of every workspace that belongs to this school.</p>
        </div>
        <span className="set-pill set-pill-lock"><Icon name="lock" size={13} /> Director only</span>
      </header>

      <div className="set-card" id="set-school-logo">
        <div className="set-card-head">
          <div>
            <h3>School logo</h3>
            <p>Replace the default EduOS mark with your school&apos;s own identity.</p>
          </div>
          {currentLogo && !staged && <span className="set-pill set-pill-success">In use</span>}
          {staged && <span className="set-pill set-pill-amber">New preview</span>}
        </div>

        <div className="set-logo-editor">
          <div className={`set-logo-preview${shownLogo ? ' has-image' : ''}`}>
            {shownLogo ? (
              <img src={shownLogo} alt={staged ? 'Preview of the new school logo' : 'Current school logo'} />
            ) : (
              <span className="set-logo-empty">
                <Icon name="building" size={28} />
                <small>No logo yet</small>
              </span>
            )}
          </div>

          <div className="set-logo-copy">
            <h4>{staged ? 'Preview the replacement' : currentLogo ? school?.name || 'Your school' : 'Add your school logo'}</h4>
            <p>
              {staged
                ? 'Nothing has changed yet. Upload the preview to replace the current logo.'
                : currentLogo
                  ? 'The current logo is used across the director, academics, teacher, registrar and student workspaces.'
                  : 'A square or wide logo works best. The uploaded file becomes the mark in every workspace sidebar.'}
            </p>
            <ul className="set-specs">
              <li><Icon name="check" size={13} /> JPG, PNG or WebP</li>
              <li><Icon name="check" size={13} /> Maximum 5 MB</li>
              <li><Icon name="check" size={13} /> Validated on the server</li>
            </ul>

            {staged && (
              <div className="set-staged-file">
                <Icon name="upload" size={15} />
                <span>{staged.file.name}</span>
                <small>{readableSize(staged.file.size)}</small>
              </div>
            )}

            <div className="set-action-row">
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
              >
                <Icon name="upload" size={15} />
                {staged ? 'Choose another' : currentLogo ? 'Replace logo' : 'Choose logo'}
              </button>
              <input
                ref={inputRef}
                type="file"
                accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                hidden
                disabled={busy}
                onChange={chooseFile}
              />
              {staged && (
                <>
                  <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={uploadLogo}>
                    {uploading ? `Uploading${progress ? ` ${progress}%` : '…'}` : 'Upload selected logo'}
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={clearStaged}>
                    Cancel preview
                  </button>
                </>
              )}
              {!staged && currentLogo && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm set-danger-text"
                  disabled={busy}
                  onClick={() => setConfirmRemove(true)}
                >
                  <Icon name="trash" size={15} />
                  Remove logo
                </button>
              )}
            </div>

            {stagedError && <div className="set-inline-error" role="alert">{stagedError}</div>}
            {uploading && (
              <div className="set-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={progress || undefined}>
                <span style={{ width: `${progress || 12}%` }} />
              </div>
            )}
            {message && (
              <div className={`set-inline-message ${message.type}`} role="status">{message.text}</div>
            )}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmRemove}
        title="Remove the school logo?"
        confirmLabel="Remove logo"
        tone="danger"
        busy={removing}
        onCancel={() => setConfirmRemove(false)}
        onConfirm={removeLogo}
      >
        <p>
          The workspace will return to the default EduOS mark. The school name and every other setting stay
          unchanged, and no other uploaded files are deleted.
        </p>
      </ConfirmDialog>
    </section>
  );
}

import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import Icon from './Icon';
import Modal from './ui/Modal';

// One shared sign-out control for every workspace (admin, academics, registrar,
// family, student, superadmin). Signing out used to be a hard `window.location`
// jump the moment the button was pressed; a fat finger on a "Sign Out" label
// threw the person off the page with no way back, so every logout now asks first.
// The modal lives here so the confirm flow cannot drift between layouts.
export default function LogoutButton({ className, iconOnly = false, label = 'Sign Out', size = 16 }) {
  const { logout } = useAuth();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} title="Sign Out" aria-label="Sign Out">
        <Icon name="signout" size={size} />
        {!iconOnly && <span>{label}</span>}
      </button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Sign out?"
        maxWidth={400}
        label="Sign out confirmation"
        footer={
          <>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
              No, stay signed in
            </button>
            <button type="button" className="btn btn-danger btn-sm" onClick={logout}>
              Yes, sign out
            </button>
          </>
        }
      >
        <p style={{ margin: 0, fontSize: 14, color: 'var(--text-muted)' }}>
          You are about to sign out of EduOS One. Any unsaved work will be lost.
        </p>
      </Modal>
    </>
  );
}
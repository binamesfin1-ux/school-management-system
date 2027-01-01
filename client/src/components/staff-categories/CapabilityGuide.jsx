import Icon from '../Icon';
import Modal from '../ui/Modal';
import CapabilityExplorer from './CapabilityExplorer';

export default function CapabilityGuide({ open, catalog, onClose }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Permission guide"
      maxWidth={920}
      label="Staff category permission guide"
      footer={<button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>}
    >
      <div className="sc-guide">
        <div className="sc-form-intro">
          <span className="sc-form-intro-icon"><Icon name="key" size={18} /></span>
          <div>
            <strong>What a category can add</strong>
            <p>
              This is the live capability registry used by the server. A category can add any unrestricted capability
              on top of a member’s role. Restricted capabilities are shown for transparency but cannot be selected.
            </p>
          </div>
        </div>
        <div className="sc-callout sc-callout-info">
          <Icon name="shield" size={16} />
          <div>
            <strong>Roles are never replaced</strong>
            <p>Role-only workflows, explicit denials and school isolation still apply. The backend checks every request against the live staff record.</p>
          </div>
        </div>
        <CapabilityExplorer catalog={catalog} selected={[]} readOnly guide />
      </div>
    </Modal>
  );
}

import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import BnexusChat from '../../components/BnexusChat';
import ModelSelector from '../../components/ModelSelector';

export default function AdminBnexus() {
  const { session } = useAuth();
  const [model, setModel] = useState('');
  return (
    <div className="page fade-in" style={{ padding: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '14px 20px 0' }}>
        <ModelSelector onChange={setModel} />
      </div>
      <BnexusChat
        userType="admin"
        keyPrefix={`${session?.school_id || 'school'}_admin_${session?.admin_id || 'none'}`}
        model={model}
        embedded
      />
    </div>
  );
}
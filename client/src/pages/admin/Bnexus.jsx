import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import BnexusChat from '../../components/BnexusChat';

export default function AdminBnexus() {
  const { session } = useAuth();
  const [model, setModel] = useState('');
  return (
    <div className="page fade-in ai-page">
      <BnexusChat
        userType="admin"
        keyPrefix={`${session?.school_id || 'school'}_admin_${session?.admin_id || 'none'}`}
        model={model}
        embedded
        onModelChange={setModel}
      />
    </div>
  );
}

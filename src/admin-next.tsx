import { SessionPolicyGate } from './components/common/SessionPolicyGate';
import { createRoot } from 'react-dom/client';
import { BoltAdminApp } from './components/admin-next/BoltAdminApp';
import './index.css';

createRoot(document.getElementById('root')!).render(<SessionPolicyGate><BoltAdminApp /></SessionPolicyGate>);

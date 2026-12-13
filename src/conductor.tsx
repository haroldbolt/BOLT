import { createRoot } from 'react-dom/client';
import { SessionPolicyGate } from './components/common/SessionPolicyGate';
import { DriverPanel } from './components/dispatch/DriverPanel';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <SessionPolicyGate><DriverPanel standalone /></SessionPolicyGate>,
);

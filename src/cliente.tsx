import { createRoot } from 'react-dom/client';
import { BoltLoading } from './components/common/BoltLoading';
import { SessionPolicyGate } from './components/common/SessionPolicyGate';
import { StorefrontPage, storefrontLegalPage } from './customer/StorefrontPage';
import './index.css';

const path = window.location.pathname;
const page = <StorefrontPage path={path} />;
createRoot(document.getElementById('root')!).render(
  storefrontLegalPage(path) ? page : <SessionPolicyGate pending={<BoltLoading />}>{page}</SessionPolicyGate>,
);

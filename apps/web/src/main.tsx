import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

const clientSessionKey = 'uch-fyd.client-session.v1';
if (!sessionStorage.getItem(clientSessionKey)) {
  const sessionId = typeof crypto?.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  sessionStorage.setItem(clientSessionKey, sessionId);
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

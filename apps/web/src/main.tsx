import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { randomId } from './api';
import './styles.css';

const clientSessionKey = 'uch-fyd.client-session.v1';
if (!sessionStorage.getItem(clientSessionKey)) {
  sessionStorage.setItem(clientSessionKey, randomId());
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

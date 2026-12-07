import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';
import '@fontsource-variable/inter';
import './themes/cloud-nine.css';
import '@fontsource-variable/space-grotesk';
import './themes/midnight-observatory.css';
import '@fontsource-variable/manrope';
import './themes/tropical-modern.css';
import '@fontsource-variable/sora';
import './themes/aurora-glass.css';
import '@fontsource-variable/dm-sans';
import './themes/coastal-calm.css';

const root = document.getElementById('root');

if (!root) throw new Error('Root element not found');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

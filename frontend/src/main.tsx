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
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import './themes/radar-room.css';
import '@fontsource-variable/nunito-sans';
import './themes/soft-clay.css';
import '@fontsource/atkinson-hyperlegible/latin-400.css';
import '@fontsource/atkinson-hyperlegible/latin-700.css';
import './themes/metro-weather.css';

const root = document.getElementById('root');

if (!root) throw new Error('Root element not found');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

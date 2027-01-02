import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import AppLoadingIndicator from './components/AppLoadingIndicator';
import PullToRefresh from './components/PullToRefresh';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { examShellName, isExamShell } from './utils/examShell';
import './index.css';
import './design.css';

// The native shell provides its own app name through the bridge; use it for the
// document title so the program and the future APK agree on what the app is.
if (isExamShell) document.title = examShellName;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <App />
          <PullToRefresh />
          <AppLoadingIndicator />
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  </React.StrictMode>
);

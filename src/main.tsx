import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/google-sans-flex'
import App from './App'
import { auth, db } from './firebase'
import { monitorAuthSessions } from './auth-session'
import './material.css'

if (auth && db) monitorAuthSessions(auth, db)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

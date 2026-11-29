import React from 'react'
import { createRoot } from 'react-dom/client'
import ParticipantApp from './ParticipantApp.jsx'
import { initShareOrigin } from './api.js'
import './styles.css'

initShareOrigin()

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ParticipantApp />
  </React.StrictMode>,
)

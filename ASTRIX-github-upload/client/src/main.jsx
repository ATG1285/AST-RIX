import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.jsx'
import { initShareOrigin } from './api.js'
import './styles.css'

initShareOrigin()

createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)

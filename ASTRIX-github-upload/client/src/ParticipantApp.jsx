import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Join from './pages/Join.jsx'
import Play from './pages/Play.jsx'

// The player app is deliberately tiny: it can only join a quiz and play it.
// It never imports the dashboard, editor, host controls, or results pages.
export default function ParticipantApp() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Join />} />
        <Route path="/join" element={<Join />} />
        <Route path="/join/:code" element={<Join />} />
        <Route path="/play/:token" element={<Play />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

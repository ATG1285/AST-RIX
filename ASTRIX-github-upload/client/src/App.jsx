import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import Layout from './components/Layout.jsx'
import Dashboard from './pages/Dashboard.jsx'
import QuizEditor from './pages/QuizEditor.jsx'
import QuizList from './pages/QuizList.jsx'
import QuizPreview from './pages/QuizPreview.jsx'
import Participants from './pages/Participants.jsx'
import Host from './pages/Host.jsx'
import Results from './pages/Results.jsx'
import Settings from './pages/Settings.jsx'

function InApp({ children }) {
  return <Layout>{children}</Layout>
}

// The creator app: everything needed to build, host, and monitor quizzes.
// Participant screens live in the separate player app (join.html).
export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<InApp><Dashboard /></InApp>} />
        <Route path="/quizzes" element={<InApp><QuizList /></InApp>} />
        <Route path="/quizzes/new" element={<InApp><QuizEditor /></InApp>} />
        <Route path="/quizzes/:id/edit" element={<InApp><QuizEditor /></InApp>} />
        <Route path="/quizzes/:id/preview" element={<InApp><QuizPreview /></InApp>} />
        <Route path="/participants" element={<InApp><Participants /></InApp>} />
        <Route path="/host" element={<InApp><Host /></InApp>} />
        <Route path="/host/:id" element={<InApp><Host /></InApp>} />
        <Route path="/results" element={<InApp><Results /></InApp>} />
        <Route path="/results/:quizId" element={<InApp><Results /></InApp>} />
        <Route path="/settings" element={<InApp><Settings /></InApp>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

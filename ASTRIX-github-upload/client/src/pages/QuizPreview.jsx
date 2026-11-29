import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, Sparkles, Clock3, Radio, BookOpen } from 'lucide-react'
import { api } from '../api.js'
import { Button, Card, Badge, PageHeader, Spinner, Alert, formatTime } from '../components/UI.jsx'

const LETTERS = ['A', 'B', 'C', 'D']

export default function QuizPreview() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [quiz, setQuiz] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    api(`/quizzes/${id}`, { ownerId: id })
      .then(setQuiz)
      .catch((err) => setError(err.message))
  }, [id])

  if (error) return <><PageHeader title="Preview unavailable" /><Alert tone="danger">{error}</Alert><Button onClick={() => navigate('/quizzes')}>Back to quizzes</Button></>
  if (!quiz) return <Spinner label="Loading preview…" />

  return (
    <>
      <PageHeader
        eyebrow="Quiz preview"
        title={quiz.title}
        subtitle={quiz.description}
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate('/quizzes')}><ArrowLeft size={16} /> Back</Button>
            <Button onClick={() => navigate(`/host/${quiz.id}`)}><Radio size={16} /> Host this quiz</Button>
          </>
        }
      />

      <div className="stats-grid">
        <Card className="stat-card stat-violet"><div className="stat-icon"><BookOpen size={22} /></div><div><div className="stat-value">{quiz.questionCount}/20</div><div className="stat-label">Questions</div></div></Card>
        <Card className="stat-card stat-orange"><div className="stat-icon"><Clock3 size={22} /></div><div><div className="stat-value">{quiz.settings.timerEnabled ? formatTime(quiz.settings.questionDuration * 1000) : 'Off'}</div><div className="stat-label">Question timer</div></div></Card>
        <Card className="stat-card stat-green"><div className="stat-icon"><Sparkles size={22} /></div><div><div className="stat-value">4</div><div className="stat-label">Double-point questions</div></div></Card>
        <Card className="stat-card stat-blue"><div className="stat-icon"><Radio size={22} /></div><div><div className="stat-value mono">{quiz.accessCode}</div><div className="stat-label">Access code</div></div></Card>
      </div>

      {quiz.instructions && <Alert tone="info">{quiz.instructions}</Alert>}

      <Card style={{ paddingBottom: 8 }}>
        {quiz.questions.map((question) => (
          <div className="preview-item" key={question.id}>
            <div style={{ display: 'flex', gap: 9, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
              <span className="q-number">{question.position}</span>
              {question.position % 5 === 0 && <Badge tone="special"><Sparkles size={11} /> SPECIAL · 2X POINTS</Badge>}
              <Badge tone="neutral">{question.basePoints} base pts</Badge>
              {question.timeLimit && <Badge tone="info">{question.timeLimit}s limit</Badge>}
            </div>
            <div className="preview-q">{question.text}</div>
            {question.image && <img src={question.image} alt="Question" style={{ maxWidth: 320, borderRadius: 12, marginBottom: 12 }} />}
            <div className="preview-options">
              {question.options.map((option, index) => (
                <div className={`preview-option ${index === question.correctIndex ? 'correct' : ''}`} key={option.id}>
                  <span className="dot">{LETTERS[index]}</span>
                  {option.text}
                  {index === question.correctIndex && <span style={{ marginLeft: 'auto', fontSize: 10 }}>CORRECT</span>}
                </div>
              ))}
            </div>
            {question.position % 5 === 0 && (
              <div style={{ fontSize: 11, color: '#a2660a', fontWeight: 700, marginTop: 8 }}>
                Winner earns {question.basePoints * 2} points for a first correct answer.
              </div>
            )}
          </div>
        ))}
      </Card>
    </>
  )
}

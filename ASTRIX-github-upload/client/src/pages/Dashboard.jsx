import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Plus, BookOpen, Radio, CheckCircle2, Users, Pencil, Trash2, Copy,
  Eye, Play, Trophy, CalendarDays, Clock3, Sparkles, ArrowRight,
} from 'lucide-react'
import { api, getOwnerKey, rememberOwner, forgetOwner } from '../api.js'
import {
  Button, Card, Badge, StatCard, PageHeader, EmptyState, Alert, Modal,
  ConfirmDialog, formatDate, formatDateTime, statusTone,
} from '../components/UI.jsx'

export default function Dashboard() {
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [quizzes, setQuizzes] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toDelete, setToDelete] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      const [dashboard, quizList] = await Promise.all([api('/dashboard'), api('/quizzes')])
      setData(dashboard)
      setQuizzes(quizList)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const runAction = async (action) => {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const duplicate = (quiz) => runAction(async () => {
    const copy = await api(`/quizzes/${quiz.id}/duplicate`, {
      method: 'POST', ownerId: quiz.id, body: {},
    })
    rememberOwner(copy.id, copy.ownerKey)
    await load()
  })

  const remove = () => {
    if (!toDelete) return
    runAction(async () => {
      await api(`/quizzes/${toDelete.id}`, { method: 'DELETE', ownerId: toDelete.id })
      forgetOwner(toDelete.id)
      setToDelete(null)
      await load()
    })
  }

  const createSample = () => runAction(async () => {
    const quiz = await api('/quizzes/sample', { method: 'POST', body: {} })
    rememberOwner(quiz.id, quiz.ownerKey)
    await load()
    navigate(`/host/${quiz.id}`)
  })

  if (loading) return <div className="spinner-wrap"><span>Loading your dashboard…</span></div>

  const counts = data?.counts || {}

  return (
    <>
      <PageHeader
        eyebrow="Command centre"
        title="Welcome to AST RIX"
        subtitle="Create, host and score live quiz competitions in one place."
        actions={
          <Button onClick={() => navigate('/quizzes/new')} disabled={busy}>
            <Plus size={17} /> Create New Quiz
          </Button>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="stats-grid">
        <StatCard icon={BookOpen} label="Total quizzes created" value={counts.totalQuizzes ?? 0} tone="violet" />
        <StatCard icon={Radio} label="Active quizzes" value={counts.activeQuizzes ?? 0} hint="Live right now" tone="green" />
        <StatCard icon={CheckCircle2} label="Completed quizzes" value={counts.completedQuizzes ?? 0} tone="blue" />
        <StatCard icon={Users} label="Total participants" value={counts.totalParticipants ?? 0} tone="orange" />
      </div>

      <div style={{ marginBottom: 26 }}>
        <div className="section-head">
          <h2>Your quizzes</h2>
          <span className="text-muted" style={{ fontSize: 12 }}>{quizzes.length} total</span>
        </div>
        {quizzes.length === 0 ? (
          <Card>
            <EmptyState
              icon={Sparkles}
              title="No quizzes yet"
              text="Build your first 20-question quiz, or generate a ready-to-host demo quiz to explore the platform instantly."
              action={
                <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                  <Button onClick={() => navigate('/quizzes/new')}><Plus size={16} /> Create Quiz</Button>
                  <Button variant="ghost" onClick={createSample} disabled={busy}><Sparkles size={16} /> Generate Demo Quiz</Button>
                </div>
              }
            />
          </Card>
        ) : (
          <div className="quiz-grid">
            {quizzes.map((quiz) => {
              const hasKey = Boolean(getOwnerKey(quiz.id))
              return (
                <Card key={quiz.id} className="quiz-card">
                  <div className="quiz-card-cover" />
                  <div className="quiz-card-top">
                    <div style={{ minWidth: 0 }}>
                      <h3>{quiz.title}</h3>
                      <div className="text-muted" style={{ fontSize: 11 }}>
                        {quiz.category} · <span className="code-chip">{quiz.accessCode}</span>
                      </div>
                    </div>
                    <Badge tone={statusTone(quiz.status)}>{quiz.status}</Badge>
                  </div>
                  <p className="quiz-desc">{quiz.description || 'No description provided.'}</p>
                  <div className="quiz-meta">
                    <span><BookOpen size={13} /> {quiz.questionCount}/20 questions</span>
                    <span><Users size={13} /> {quiz.participantCount} joined</span>
                    <span><CalendarDays size={13} /> {formatDate(quiz.createdAt)}</span>
                  </div>
                  <div className="quiz-card-actions">
                    <Button variant="ghost" size="xs" onClick={() => navigate(`/quizzes/${quiz.id}/preview`)}><Eye size={13} /> Preview</Button>
                    {hasKey && <>
                      <Button variant="ghost" size="xs" onClick={() => navigate(`/quizzes/${quiz.id}/edit`)}><Pencil size={13} /> Edit</Button>
                      <Button variant="ghost" size="xs" onClick={() => duplicate(quiz)} disabled={busy}><Copy size={13} /> Duplicate</Button>
                      <Button variant="ghost" size="xs" className="text-danger" onClick={() => setToDelete(quiz)} disabled={busy}><Trash2 size={13} /> Delete</Button>
                    </>}
                    <Button variant="soft" size="xs" onClick={() => navigate(`/host/${quiz.id}`)}><Radio size={13} /> Host</Button>
                    {quiz.status === 'completed' && (
                      <Button variant="soft" size="xs" onClick={() => navigate(`/results/${quiz.id}`)}><Trophy size={13} /> Results</Button>
                    )}
                  </div>
                </Card>
              )
            })}
          </div>
        )}
      </div>

      <div className="dashboard-grid">
        <Card>
          <div className="section-head">
            <h2><Clock3 size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Recent activity</h2>
          </div>
          {(data?.recentActivity || []).length === 0 ? (
            <p className="text-muted" style={{ fontSize: 12.5 }}>Activity will appear here once you create a quiz.</p>
          ) : (
            <div className="activity-list">
              {data.recentActivity.map((item) => (
                <div className="activity-row" key={item.id}>
                  <div className="activity-icon"><BookOpen size={16} /></div>
                  <div className="activity-main">
                    <strong>{item.title}</strong>
                    <span>{item.participantCount} participants · {formatDateTime(item.timestamp)}</span>
                  </div>
                  <Badge tone={statusTone(item.status)}>{item.status}</Badge>
                  <ArrowRight size={15} className="text-muted" />
                </div>
              ))}
            </div>
          )}
        </Card>
        <Card>
          <div className="section-head">
            <h2><Trophy size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Recent results</h2>
            <button className="link" onClick={() => navigate('/results')}>View all</button>
          </div>
          {(data?.recentResults || []).length === 0 ? (
            <p className="text-muted" style={{ fontSize: 12.5 }}>Completed competitions will show their winners here.</p>
          ) : (
            <div>
              {data.recentResults.map((item, index) => (
                <div className="winner-row" key={item.quizId}>
                  <div className={`medal medal-${index + 1}`}>{index + 1}</div>
                  <div className="activity-main">
                    <strong>{item.winner?.name || 'No participants'}</strong>
                    <span>{item.title} · {formatDate(item.endedAt)}</span>
                  </div>
                  <strong style={{ fontSize: 13 }}>{item.winner?.score ?? 0} pts</strong>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title="Delete this quiz?"
        message={`“${toDelete?.title || ''}” and all of its participants, answers and results will be permanently removed. This cannot be undone.`}
        confirmLabel="Delete quiz"
        danger
      />
    </>
  )
}

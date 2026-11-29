import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Search, Plus, Pencil, Trash2, Copy, Eye, Radio, Trophy, Send, BookOpen, Users,
} from 'lucide-react'
import { api, getOwnerKey, rememberOwner, forgetOwner } from '../api.js'
import {
  Button, Card, Badge, PageHeader, Alert, ConfirmDialog, EmptyState,
  formatDate, statusTone,
} from '../components/UI.jsx'

export default function QuizList() {
  const navigate = useNavigate()
  const [quizzes, setQuizzes] = useState([])
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toDelete, setToDelete] = useState(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      setQuizzes(await api('/quizzes'))
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { load() }, [])

  const filtered = useMemo(() => quizzes.filter((quiz) => {
    const matchesSearch = `${quiz.title} ${quiz.description} ${quiz.accessCode}`.toLowerCase().includes(search.toLowerCase())
    const matchesStatus = status === 'all' || quiz.status === status
    return matchesSearch && matchesStatus
  }), [quizzes, search, status])

  const run = async (action) => {
    setBusy(true)
    setError('')
    try { await action() } catch (err) { setError(err.message) } finally { setBusy(false) }
  }

  const duplicate = (quiz) => run(async () => {
    const copy = await api(`/quizzes/${quiz.id}/duplicate`, { method: 'POST', body: {}, ownerId: quiz.id })
    rememberOwner(copy.id, copy.ownerKey)
    await load()
  })

  const publish = (quiz) => run(async () => {
    await api(`/quizzes/${quiz.id}/publish`, { method: 'POST', body: {}, ownerId: quiz.id })
    await load()
  })

  const remove = () => run(async () => {
    await api(`/quizzes/${toDelete.id}`, { method: 'DELETE', ownerId: toDelete.id })
    forgetOwner(toDelete.id)
    setToDelete(null)
    await load()
  })

  if (loading) return <div className="spinner-wrap">Loading quizzes…</div>

  return (
    <>
      <PageHeader
        eyebrow="Library"
        title="Manage quizzes"
        subtitle="Edit, duplicate, preview and host all of your quizzes."
        actions={<Button onClick={() => navigate('/quizzes/new')}><Plus size={16} /> Create Quiz</Button>}
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <div className="toolbar">
        <div className="search"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by title, description or code…" /></div>
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="draft">Draft</option>
          <option value="published">Published</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="completed">Completed</option>
        </select>
        <span className="text-muted" style={{ fontSize: 12 }}>{filtered.length} quiz(zes)</span>
      </div>

      {filtered.length === 0 ? (
        <Card><EmptyState icon={BookOpen} title="No quizzes found" text="Try a different search, or create a new quiz." action={<Button onClick={() => navigate('/quizzes/new')}>Create Quiz</Button>} /></Card>
      ) : (
        <Card style={{ padding: 0, overflow: 'hidden' }}>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Quiz</th><th>Code</th><th>Status</th><th>Questions</th><th>Participants</th><th>Created</th><th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((quiz) => {
                  const hasKey = Boolean(getOwnerKey(quiz.id))
                  return (
                    <tr key={quiz.id}>
                      <td><strong>{quiz.title}</strong><div className="text-muted" style={{ fontSize: 11 }}>{quiz.category}</div></td>
                      <td><span className="code-chip">{quiz.accessCode}</span></td>
                      <td><Badge tone={statusTone(quiz.status)}>{quiz.status}</Badge></td>
                      <td>{quiz.questionCount}/20</td>
                      <td>{quiz.participantCount}</td>
                      <td>{formatDate(quiz.createdAt)}</td>
                      <td>
                        <div className="chip-row" style={{ justifyContent: 'flex-end' }}>
                          <Button variant="ghost" size="xs" onClick={() => navigate(`/quizzes/${quiz.id}/preview`)} title="Preview"><Eye size={13} /></Button>
                          <Button variant="ghost" size="xs" onClick={() => navigate(`/host/${quiz.id}`)} title="Host"><Radio size={13} /></Button>
                          {quiz.status === 'completed' && <Button variant="ghost" size="xs" onClick={() => navigate(`/results/${quiz.id}`)} title="Results"><Trophy size={13} /></Button>}
                          {hasKey && <>
                            {quiz.status === 'draft' && <Button variant="ghost" size="xs" onClick={() => publish(quiz)} disabled={busy} title="Publish"><Send size={13} /></Button>}
                            <Button variant="ghost" size="xs" onClick={() => navigate(`/quizzes/${quiz.id}/edit`)} title="Edit"><Pencil size={13} /></Button>
                            <Button variant="ghost" size="xs" onClick={() => duplicate(quiz)} disabled={busy} title="Duplicate"><Copy size={13} /></Button>
                            <Button variant="ghost" size="xs" className="text-danger" onClick={() => setToDelete(quiz)} title="Delete"><Trash2 size={13} /></Button>
                          </>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={remove}
        title="Delete quiz?"
        message={`“${toDelete?.title || ''}” and all its data will be deleted permanently.`}
        confirmLabel="Delete"
        danger
      />
    </>
  )
}

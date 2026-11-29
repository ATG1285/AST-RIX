import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, Users, Eye, ArrowUpDown } from 'lucide-react'
import { api, getShareOrigin, openExternal } from '../api.js'
import {
  Button, Card, Badge, PageHeader, Alert, EmptyState, Modal, Spinner,
  formatDate, formatTime, statusTone,
} from '../components/UI.jsx'

export default function Participants() {
  const navigate = useNavigate()
  const [participants, setParticipants] = useState([])
  const [quizzes, setQuizzes] = useState([])
  const [search, setSearch] = useState('')
  const [quizFilter, setQuizFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [sort, setSort] = useState('score-desc')
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    Promise.all([api('/participants'), api('/quizzes')])
      .then(([people, quizList]) => { setParticipants(people); setQuizzes(quizList) })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false))
  }, [])

  const filtered = useMemo(() => {
    const list = participants.filter((person) => {
      const matchesSearch = `${person.name} ${person.participantId} ${person.quizTitle}`.toLowerCase().includes(search.toLowerCase())
      const matchesQuiz = quizFilter === 'all' || String(person.quizId) === quizFilter
      const matchesStatus = statusFilter === 'all' || person.quizStatus === statusFilter
      return matchesSearch && matchesQuiz && matchesStatus
    })
    const [key, direction] = sort.split('-')
    return list.sort((a, b) => {
      let result = 0
      if (key === 'name') result = a.name.localeCompare(b.name)
      else if (key === 'score') result = a.totalScore - b.totalScore
      else if (key === 'rank') result = (a.finalRank || 9999) - (b.finalRank || 9999)
      else result = a.joinedAt - b.joinedAt
      return direction === 'desc' ? -result : result
    })
  }, [participants, search, quizFilter, statusFilter, sort])

  const openDetail = async (person) => {
    setDetailLoading(true)
    setDetail(null)
    try {
      setDetail(await api(`/participants/${person.id}/result`))
    } catch (err) {
      setError(err.message)
    } finally {
      setDetailLoading(false)
    }
  }

  if (loading) return <Spinner label="Loading participants…" />

  return (
    <>
      <PageHeader
        eyebrow="People"
        title="Participants"
        subtitle="Every registered player, their generated ID and competition results."
      />
      {error && <Alert tone="danger">{error}</Alert>}

      <div className="toolbar">
        <div className="search"><input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, ID or quiz…" /></div>
        <select value={quizFilter} onChange={(e) => setQuizFilter(e.target.value)}>
          <option value="all">All quizzes</option>
          {quizzes.map((quiz) => <option key={quiz.id} value={quiz.id}>{quiz.title}</option>)}
        </select>
        <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">Any quiz status</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="completed">Completed</option>
          <option value="published">Registration open</option>
          <option value="draft">Draft</option>
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} title="Sort">
          <option value="score-desc">Highest score</option>
          <option value="score-asc">Lowest score</option>
          <option value="rank-asc">Best rank</option>
          <option value="name-asc">Name A–Z</option>
          <option value="joined-desc">Recently joined</option>
        </select>
        <span className="text-muted" style={{ fontSize: 12 }}>{filtered.length} shown</span>
      </div>

      {filtered.length === 0 ? (
        <Card><EmptyState icon={Users} title="No participants found" text="Participants appear here as soon as they register for a quiz." /></Card>
      ) : (
        <Card style={{ padding: 0, overflow: 'hidden' }}>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Participant</th><th>Generated ID</th><th>Quiz</th><th>Score</th><th>Correct</th><th>Status</th><th>Rank</th><th>Joined</th><th />
                </tr>
              </thead>
              <tbody>
                {filtered.map((person) => (
                  <tr key={person.id}>
                    <td><strong>{person.name}</strong></td>
                    <td className="mono">{person.participantId}</td>
                    <td>{person.quizTitle}</td>
                    <td className="score-strong">{person.totalScore}</td>
                    <td>{person.correct}</td>
                    <td><Badge tone={statusTone(person.quizStatus)}>{person.quizStatus}</Badge></td>
                    <td>{person.finalRank ? <span className={`rank-badge rank-${person.finalRank}`}>#{person.finalRank}</span> : '—'}</td>
                    <td>{formatDate(person.joinedAt)}</td>
                    <td><Button variant="ghost" size="xs" onClick={() => openDetail(person)} title="View result"><Eye size={14} /></Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal
        open={Boolean(detail || detailLoading)}
        onClose={() => setDetail(null)}
        title={detail ? `Result · ${detail.name}` : 'Loading result…'}
        size="lg"
        footer={<Button variant="ghost" onClick={() => setDetail(null)}>Close</Button>}
      >
        {detailLoading && <Spinner label="Loading participant result…" />}
        {detail && <>
          <div className="score-detail-grid">
            <div className="score-detail-item"><span>Total score</span><strong>{detail.totalScore}</strong></div>
            <div className="score-detail-item"><span>Rank</span><strong>#{detail.rank || '—'}</strong></div>
            <div className="score-detail-item"><span>Correct</span><strong className="text-success">{detail.correct}</strong></div>
            <div className="score-detail-item"><span>Incorrect</span><strong className="text-danger">{detail.incorrect}</strong></div>
            <div className="score-detail-item"><span>Unanswered</span><strong>{detail.unanswered}</strong></div>
            <div className="score-detail-item"><span>Completion time</span><strong>{formatTime(detail.completionTimeMs)}</strong></div>
          </div>
          <div className="alert alert-info">Quiz: {detail.quizTitle} · ID: <span className="mono">{detail.participantId}</span></div>
          <div className="data-table-wrap">
            <table className="data-table" style={{ minWidth: 560 }}>
              <thead><tr><th>#</th><th>Question</th><th>Status</th><th>Position</th><th>Base</th><th>Multiplier</th><th>Points</th></tr></thead>
              <tbody>
                {detail.questionScores.map((row) => (
                  <tr key={row.questionNumber}>
                    <td>{row.questionNumber}{row.special && <span style={{ color: '#c98600', marginLeft: 4 }}>★</span>}</td>
                    <td>{row.questionText}</td>
                    <td><Badge tone={row.status === 'correct' ? 'success' : row.status === 'incorrect' ? 'danger' : 'neutral'}>{row.status}</Badge></td>
                    <td>{row.answerOrder ? `#${row.answerOrder}` : '—'}</td>
                    <td>{row.basePoints}</td>
                    <td>{row.multiplierPercent}%{row.special && ' ×2'}</td>
                    <td className="score-strong">{row.earnedPoints}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {detail.sessionToken && <div style={{ marginTop: 16 }}>
            <Button variant="soft" size="sm" onClick={() => openExternal(`${getShareOrigin()}/play/${detail.sessionToken}`, '_blank')}>Open participant live view</Button>
          </div>}
        </>}
      </Modal>
    </>
  )
}

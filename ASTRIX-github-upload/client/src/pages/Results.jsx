import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Trophy, Crown, ArrowLeft, Medal, Eye, Download } from 'lucide-react'
import { api } from '../api.js'
import {
  Button, Card, Badge, PageHeader, EmptyState, Spinner, Alert, Modal,
  formatTime, formatDate,
} from '../components/UI.jsx'

export default function Results() {
  const { quizId } = useParams()
  return quizId ? <ResultDetail quizId={Number(quizId)} /> : <ResultList />
}

function ResultList() {
  const navigate = useNavigate()
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    api('/results').then(setResults).catch((err) => setError(err.message)).finally(() => setLoading(false))
  }, [])

  if (loading) return <Spinner label="Loading results…" />

  return (
    <>
      <PageHeader eyebrow="Archive" title="Results & leaderboard" subtitle="Final standings for every completed competition." />
      {error && <Alert tone="danger">{error}</Alert>}
      {results.length === 0 ? (
        <Card><EmptyState icon={Trophy} title="No results yet" text="Once a quiz is completed, its winner podium and leaderboard will appear here." /></Card>
      ) : (
        <div className="quiz-grid">
          {results.map((result) => (
            <Card key={result.id} className="quiz-card">
              <div className="quiz-card-top">
                <div><h3>{result.title}</h3><span className="text-muted" style={{ fontSize: 11 }}>{formatDate(result.endedAt)}</span></div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <Badge tone={result.mode === 'competitive' ? 'violet' : 'neutral'}>{result.mode === 'competitive' ? 'Tournament' : 'Casual'}</Badge>
                  <Badge tone="success">Completed</Badge>
                </div>
              </div>
              <div className="activity-row" style={{ padding: '6px 0' }}>
                <div className="medal medal-1"><Trophy size={15} /></div>
                <div className="activity-main">
                  <strong>{result.winner?.name || 'No participants'}</strong>
                  <span>{result.participantCount} participants</span>
                </div>
                <strong>{result.winner?.score ?? 0} pts</strong>
              </div>
              <div className="quiz-card-actions">
                <Button variant="soft" size="xs" onClick={() => navigate(`/results/${result.id}`)}><Trophy size={13} /> View leaderboard</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  )
}

function ResultDetail({ quizId }) {
  const navigate = useNavigate()
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [detail, setDetail] = useState(null)

  useEffect(() => {
    api(`/results/${quizId}`).then(setResult).catch((err) => setError(err.message)).finally(() => setLoading(false))
  }, [quizId])

  if (loading) return <Spinner label="Loading final results…" />
  if (error) return <><Alert tone="danger">{error}</Alert><Button onClick={() => navigate('/results')}>Back to results</Button></>

  const competitive = result.mode === 'competitive'

  const exportCsv = () => {
    const header = [
      'Rank', 'Name', 'Participant ID',
      ...(competitive ? ['Outcome', 'Round Reached', 'Round Scores'] : []),
      'Total Points', 'Correct', 'Incorrect', 'Unanswered', 'Completion Time',
    ]
    const rows = result.participants.map((person) => [
      person.rank, person.name, person.participantId,
      ...(competitive ? [person.outcome, person.roundReached, (person.roundScores || []).join(' / ')] : []),
      person.totalScore, person.correct, person.incorrect, person.unanswered, formatTime(person.completionTimeMs),
    ])
    const csv = [header, ...rows].map((row) => row.map((value) => `"${String(value).replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `ast-rix-${quizId}-leaderboard.csv`
    link.click()
    URL.revokeObjectURL(url)
  }

  const podiumOrder = [result.podium[1], result.podium[0], result.podium[2]].filter(Boolean)

  return (
    <>
      <PageHeader
        eyebrow="Final results"
        title={result.quizTitle}
        subtitle={`${competitive ? `${result.roundsPlayed} rounds played · ${result.questionsPerRound} questions per round · ranked by final-round score` : `${result.totalQuestions} questions · ranked by total points`} · ${result.participants.length} participants · completed ${formatDate(result.endedAt)}`}
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate('/results')}><ArrowLeft size={16} /> All results</Button>
            <Button variant="ghost" onClick={exportCsv}><Download size={16} /> Export CSV</Button>
          </>
        }
      />

      {result.participants.length === 0 ? (
        <Card><EmptyState icon={Trophy} title="No participants" text="This quiz ended without any registered participants." /></Card>
      ) : (
        <>
          {competitive && result.winner && (
            <div className="winner-banner">
              <Trophy size={18} /> <strong>{result.winner.name}</strong> wins the tournament
              <span>{result.winner.totalScore} total pts · reached R{result.winner.roundReached || result.roundsPlayed}</span>
            </div>
          )}
          <div className="podium">
            {podiumOrder.map((person) => (
              <div key={person.participantId} className={`podium-card ${person.rank === 1 ? 'first' : person.rank === 2 ? 'second' : 'third'}`}>
                <div className="podium-rank">{person.rank}</div>
                <div className="podium-crown">{person.rank === 1 ? '👑' : person.rank === 2 ? '🥈' : '🥉'}</div>
                <div style={{ fontSize: 10, fontWeight: 800, letterSpacing: '0.1em', color: '#6b7285', textTransform: 'uppercase' }}>
                  {person.rank === 1 ? '1st place' : person.rank === 2 ? '2nd place' : '3rd place'}
                </div>
                <div className="podium-name">{person.name}</div>
                <div className="podium-id">{person.participantId}</div>
                <div className="podium-score">{person.totalScore}<span>points</span></div>
              </div>
            ))}
          </div>

          <Card style={{ padding: 0, overflow: 'hidden', marginBottom: 18 }}>
            <div className="section-head" style={{ padding: '18px 20px 0' }}>
              <h2><Medal size={17} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Full leaderboard</h2>
              <span className="text-muted" style={{ fontSize: 11.5 }}>
                {competitive
                  ? 'Ranked by furthest round reached, then final-round score and completion time'
                  : 'Ranked by total points, then fastest completion'}
              </span>
            </div>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Rank</th><th>Name</th><th>Participant ID</th>
                    {competitive && <><th>Outcome</th><th>Round</th><th>Round Scores</th></>}
                    <th>Total Points</th><th>Correct</th><th>Incorrect</th><th>Unanswered</th><th>Completion Time</th><th />
                  </tr>
                </thead>
                <tbody>
                  {result.participants.map((person) => (
                    <tr key={person.participantId}>
                      <td><span className={`rank-badge rank-${person.rank}`}>{person.rank}</span></td>
                      <td><strong>{person.name}</strong></td>
                      <td className="mono">{person.participantId}</td>
                      {competitive && <>
                        <td><Badge tone={person.outcome === 'winner' ? 'warning' : person.outcome === 'eliminated' ? 'danger' : 'success'}>{person.outcome}</Badge></td>
                        <td>R{person.roundReached || 1}</td>
                        <td className="mono">{(person.roundScores || []).join(' · ') || '—'}</td>
                      </>}
                      <td className="score-strong">{person.totalScore}</td>
                      <td className="text-success">{person.correct}</td>
                      <td className="text-danger">{person.incorrect}</td>
                      <td>{person.unanswered}</td>
                      <td className="mono">{formatTime(person.completionTimeMs)}</td>
                      <td><Button variant="ghost" size="xs" onClick={() => setDetail(person)} title="Question breakdown"><Eye size={14} /></Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </>
      )}

      <Modal open={Boolean(detail)} onClose={() => setDetail(null)} title={`Scorecard · ${detail?.name || ''}`} size="lg" footer={<Button variant="ghost" onClick={() => setDetail(null)}>Close</Button>}>
        {detail && <>
          <div className="score-detail-grid">
            <div className="score-detail-item"><span>Total score</span><strong>{detail.totalScore}</strong></div>
            <div className="score-detail-item"><span>Rank</span><strong>#{detail.rank}</strong></div>
            {competitive && <>
              <div className="score-detail-item"><span>Outcome</span><strong>{detail.outcome}</strong></div>
              <div className="score-detail-item"><span>Round reached</span><strong>R{detail.roundReached || 1}</strong></div>
              <div className="score-detail-item"><span>Round scores</span><strong>{(detail.roundScores || []).join(' · ') || '—'}</strong></div>
            </>}
            <div className="score-detail-item"><span>Correct</span><strong className="text-success">{detail.correct}</strong></div>
            <div className="score-detail-item"><span>Incorrect</span><strong className="text-danger">{detail.incorrect}</strong></div>
            <div className="score-detail-item"><span>Unanswered</span><strong>{detail.unanswered}</strong></div>
            <div className="score-detail-item"><span>Completion time</span><strong>{formatTime(detail.completionTimeMs)}</strong></div>
          </div>
          <div className="data-table-wrap">
            <table className="data-table" style={{ minWidth: 620 }}>
              <thead>
                <tr>
                  <th>#</th>{competitive && <th>Round</th>}<th>Question</th><th>Status</th>
                  <th>Answer</th><th>Position</th><th>Base</th><th>Multiplier</th><th>Points</th>
                </tr>
              </thead>
              <tbody>
                {detail.questionScores.map((row) => (
                  <tr key={row.questionNumber}>
                    <td>{row.questionNumber}{row.special && <span style={{ color: '#c98600', marginLeft: 3 }}>★</span>}</td>
                    {competitive && <td>R{row.roundNumber || 1}</td>}
                    <td>{row.questionText}</td>
                    <td><Badge tone={row.status === 'correct' ? 'success' : row.status === 'incorrect' ? 'danger' : 'neutral'}>{row.status}</Badge></td>
                    <td>{row.selectedAnswer || '—'}</td>
                    <td>{row.answerOrder ? `#${row.answerOrder}` : '—'}</td>
                    <td>{row.basePoints}</td>
                    <td>{row.multiplierPercent}%{row.special && ' ×2'}</td>
                    <td className="score-strong">{row.earnedPoints}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>}
      </Modal>
    </>
  )
}

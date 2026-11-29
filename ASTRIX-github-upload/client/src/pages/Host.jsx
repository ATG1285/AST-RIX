import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  Radio, Play, Pause, PlayCircle, SkipForward, Square, Users, CheckCircle2,
  Clock3, Trophy, Ticket, Copy, ExternalLink, ArrowLeft, Sparkles, ShieldAlert,
  Eye, Palette, QrCode, Bot,
} from 'lucide-react'
import { api, getOwnerKey, getShareOrigin, openExternal, rememberOwner } from '../api.js'
import { useQuizSocket } from '../hooks/useQuizSocket.js'
import { applyCreatorTheme } from '../theme.js'
import { QRImage, JoinQRModal, joinUrl } from '../components/JoinQR.jsx'
import {
  Button, Card, Badge, PageHeader, Alert, EmptyState, Spinner, Modal,
  formatTime, statusTone,
} from '../components/UI.jsx'

const MODE_COMPETITIVE = 'competitive'

function isCompetitiveQuiz(quiz) {
  return quiz?.mode === MODE_COMPETITIVE
}

function effectiveRoundCount(quiz) {
  if (!isCompetitiveQuiz(quiz)) return 1
  return (Number(quiz.initialParticipantCount) || 0) <= 40 ? 3 : Number(quiz.roundCount) || 4
}

function advancementLimit(state) {
  if (!isCompetitiveQuiz(state?.quiz)) return 0
  const quiz = state.quiz
  const initial = Number(quiz.initialParticipantCount) || state.totalParticipants || 0
  const smallField = initial > 0 && initial <= 40
  const round = Number(quiz.currentRound) || 0
  if (round === 0) {
    return smallField ? 4 : Math.max(1, Math.ceil(initial * 0.1))
  }
  if (round === 1) return smallField ? 2 : 4
  if (round === 2) return smallField ? 1 : 2
  return 1
}

function advancementText(state) {
  const limit = advancementLimit(state)
  const round = Number(state.quiz?.currentRound) || 0
  if (round >= effectiveRoundCount(state.quiz) - 1) return 'Final round — winner decided here'
  return `Top ${limit} advance from this round`
}

function participantStageLabel(person) {
  if (person.kicked) return 'Kicked'
  if (person.active === false) return `Out R${person.eliminatedRound || '?'}`
  if (person.qualifiedFromRound) return `Qualified R${person.qualifiedFromRound}`
  return `In R${person.roundReached || 1}`
}

export default function Host() {
  const { id } = useParams()
  return id ? <HostPanel id={Number(id)} /> : <HostList />
}

function HostList() {
  const navigate = useNavigate()
  const [quizzes, setQuizzes] = useState([])
  const [loading, setLoading] = useState(true)
  const [qrQuiz, setQrQuiz] = useState(null)

  useEffect(() => {
    api('/quizzes').then(setQuizzes).finally(() => setLoading(false))
  }, [])

  const hosted = quizzes.filter((quiz) => ['published', 'active', 'paused'].includes(quiz.status))

  if (loading) return <Spinner label="Loading hosting dashboard…" />

  return (
    <>
      <PageHeader eyebrow="Go live" title="Live hosting" subtitle="Open a quiz control panel to start and manage a competition." />
      {hosted.length === 0 ? (
        <Card>
          <EmptyState
            icon={Radio}
            title="Nothing to host right now"
            text="Publish a quiz to make it available for registration, then open its hosting panel."
            action={<Button onClick={() => navigate('/quizzes')}>Browse quizzes</Button>}
          />
        </Card>
      ) : (
        <div className="quiz-grid">
          {hosted.map((quiz) => (
            <Card key={quiz.id} className="quiz-card">
              <div className="quiz-card-top">
                <div><h3>{quiz.title}</h3><span className="code-chip">{quiz.accessCode}</span></div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  <Badge tone={isCompetitiveQuiz(quiz) ? 'violet' : 'neutral'}>{isCompetitiveQuiz(quiz) ? 'Tournament' : 'Casual'}</Badge>
                  <Badge tone={statusTone(quiz.status)}>{quiz.status}</Badge>
                </div>
              </div>
              <div className="quiz-meta">
                <span><Users size={13} /> {quiz.participantCount} registered</span>
                <span><Radio size={13} /> {isCompetitiveQuiz(quiz) ? `${quiz.roundCount} rounds · ${quiz.questionsPerRound} per round` : `${quiz.questionCount} questions`}</span>
              </div>
              <div className="quiz-card-actions">
                <Button variant="soft" size="xs" onClick={() => navigate(`/host/${quiz.id}`)}><Radio size={13} /> Open control panel</Button>
                <Button variant="ghost" size="xs" onClick={() => setQrQuiz(quiz)}><QrCode size={13} /> QR code</Button>
                <Button variant="ghost" size="xs" onClick={() => openExternal(`${getShareOrigin()}/join.html?code=${quiz.accessCode}`, '_blank')}><ExternalLink size={13} /> Player link</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
      {quizzes.filter((quiz) => quiz.status === 'completed').length > 0 && (
        <div style={{ marginTop: 24 }}>
          <div className="section-head"><h2>Completed sessions</h2></div>
          <Card style={{ padding: 0, overflow: 'hidden' }}>
            <div className="data-table-wrap">
              <table className="data-table">
                <thead><tr><th>Quiz</th><th>Code</th><th>Mode</th><th>Participants</th><th /><th /></tr></thead>
                <tbody>
                  {quizzes.filter((quiz) => quiz.status === 'completed').map((quiz) => (
                    <tr key={quiz.id}>
                      <td><strong>{quiz.title}</strong></td>
                      <td className="code-chip">{quiz.accessCode}</td>
                      <td>{isCompetitiveQuiz(quiz) ? 'Tournament' : 'Casual'}</td>
                      <td>{quiz.participantCount}</td>
                      <td><Button variant="ghost" size="xs" onClick={() => navigate(`/host/${quiz.id}`)}>Panel</Button></td>
                      <td><Button variant="soft" size="xs" onClick={() => navigate(`/results/${quiz.id}`)}>Results</Button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
      <JoinQRModal open={Boolean(qrQuiz)} onClose={() => setQrQuiz(null)} code={qrQuiz?.accessCode || ''} />
    </>
  )
}

function HostPanel({ id }) {
  const navigate = useNavigate()
  // A host access link carries the key in the URL fragment, which is never
  // sent to the server. Opening it on another PC imports the key locally.
  const sharedOwnerKey = useMemo(
    () => new URLSearchParams(window.location.hash.slice(1)).get('owner') || '',
    [],
  )
  const ownerKey = getOwnerKey(id) || sharedOwnerKey
  const [state, setState] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [showResults, setShowResults] = useState(false)
  const [showJoinQR, setShowJoinQR] = useState(false)
  const [shareOrigin, setShareOrigin] = useState(getShareOrigin())
  const [aiCount, setAiCount] = useState(1)
  const [aiAccuracy, setAiAccuracy] = useState(70)

  useEffect(() => {
    if (!sharedOwnerKey) return
    rememberOwner(id, sharedOwnerKey)
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`)
  }, [id, sharedOwnerKey])

  const onState = useCallback((next) => setState(next), [])
  const { connected, error: socketError } = useQuizSocket({
    quizId: id,
    role: 'host',
    ownerKey,
    onState,
  })

  useEffect(() => {
    if (!ownerKey) return
    api(`/host/${id}/state`, { ownerId: id }).then(setState).catch((err) => setError(err.message))
  }, [id, ownerKey])

  // Prefer a running public tunnel for player links so mobile players can
  // join; fall back to the LAN address when no tunnel has been started.
  useEffect(() => {
    api('/config').then((config) => {
      if (config.shareUrl) setShareOrigin(config.shareUrl)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250)
    return () => clearInterval(timer)
  }, [])

  // The host panel previews the same theme players see for this quiz.
  useEffect(() => {
    if (!state?.quiz?.theme) return undefined
    return applyCreatorTheme(state.quiz.theme)
  }, [state?.quiz?.theme?.primary, state?.quiz?.theme?.secondary, state?.quiz?.theme?.background])

  const action = async (name, extra = {}, busyKey = name) => {
    setBusy(busyKey)
    setError('')
    try {
      await api(`/host/${id}/${name}`, { method: 'POST', ownerId: id, body: extra })
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy('')
    }
  }

  if (!ownerKey) {
    return (
      <>
        <PageHeader title="Hosting unavailable" eyebrow="Access" />
        <Alert tone="warning"><ShieldAlert size={18} /> You need the organizer's host access link to control this quiz. Ask the creator to copy it from their hosting panel, then open it on this PC.</Alert>
        <Button variant="ghost" onClick={() => navigate('/host')}>Back to hosting</Button>
      </>
    )
  }

  if (!state) return <Spinner label="Connecting to control panel…" />

  if (state.error) return <Alert tone="danger">{state.error}</Alert>

  const quiz = state.quiz
  const competitive = isCompetitiveQuiz(quiz)
  const rounds = effectiveRoundCount(quiz)
  const currentRound = Number(quiz.currentRound) || 0
  const phase = quiz.phase
  const status = quiz.status
  const remaining = state.timing?.deadline ? Math.max(0, state.timing.deadline - now) : null
  const nextRemaining = state.timing?.nextDueAt ? Math.max(0, state.timing.nextDueAt - now) : null
  const isLive = status === 'active'
  const paused = status === 'paused'
  const resultCards = state.resultVariants?.length
    ? state.resultVariants
    : state.result ? [state.result] : []
  const canManageAI = !isLive && !paused && status !== 'completed'
  const aiPlayers = state.participants.filter((person) => person.isAI && !person.kicked)

  return (
    <>
      <PageHeader
        eyebrow="Organizer control panel"
        title={quiz.title}
        subtitle={`${competitive ? `${rounds} rounds · ${quiz.questionsPerRound} fresh questions per round` : `${quiz.questionCount} questions`} · ${quiz.settings.timerEnabled ? `${quiz.settings.questionDuration}s per question` : 'untimed'} · created ${new Date(quiz.createdAt).toLocaleDateString()}`}
        actions={
          <>
            <Button variant="ghost" onClick={() => navigate('/host')}><ArrowLeft size={16} /> All sessions</Button>
            {status === 'completed' && <Button onClick={() => navigate(`/results/${id}`)}><Trophy size={16} /> Final results</Button>}
          </>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}
      {socketError && <Alert tone="warning">{socketError}</Alert>}

      <div className="code-banner host-join-banner">
        <div className="host-join-code">
          <div className="label">Quiz access code</div>
          <div className="code">{quiz.accessCode}</div>
          <div style={{ color: '#c3baf0', fontSize: 11.5, marginTop: 4 }}>Players scan the QR code or use the player link — your host controls stay private.</div>
        </div>
        <button type="button" className="host-qr-button" onClick={() => setShowJoinQR(true)} title="Show a large QR code for players to scan">
          <QRImage url={joinUrl(shareOrigin, quiz.accessCode)} size={92} />
          <span><QrCode size={13} /> Show QR</span>
        </button>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button variant="soft" onClick={() => navigator.clipboard?.writeText(quiz.accessCode)}><Copy size={15} /> Copy code</Button>
          <Button onClick={() => navigator.clipboard?.writeText(joinUrl(shareOrigin, quiz.accessCode))}><Copy size={15} /> Copy player link</Button>
          <Button variant="soft" onClick={() => openExternal(joinUrl(shareOrigin, quiz.accessCode), '_blank')}><ExternalLink size={15} /> Open Player App</Button>
        </div>
      </div>

      <JoinQRModal open={showJoinQR} onClose={() => setShowJoinQR(false)} code={quiz.accessCode} initialOrigin={shareOrigin} />

      <div className="code-banner" style={{ marginTop: 12, borderColor: 'rgba(167,139,250,0.45)' }}>
        <div>
          <div className="label">Host on another PC</div>
          <div style={{ color: '#c3baf0', fontSize: 11.5, marginTop: 4 }}>
            Copy this link to open the Creator App with full control of this quiz on another computer. Keep it private — anyone with the link can host.
          </div>
        </div>
        <Button
          variant="soft"
          onClick={() => navigator.clipboard?.writeText(`${getShareOrigin()}/host/${id}#owner=${encodeURIComponent(ownerKey)}`)}
        >
          <Copy size={15} /> Copy host access link
        </Button>
      </div>

      {competitive && (
        <Card className="ladder-card">
          <div className="section-head">
            <h2><Trophy size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} />Tournament ladder</h2>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Badge tone="violet">Round {Math.min(currentRound + 1, rounds)} of {rounds}</Badge>
              <Badge tone={quiz.antiCheatEnabled ? 'danger' : 'neutral'}>
                <ShieldAlert size={11} /> Punishment {quiz.antiCheatEnabled ? 'on' : 'off'}
              </Badge>
            </div>
          </div>
          <div className="ladder-steps">
            {(Number(quiz.initialParticipantCount) || 0) > 40 && (
              <span className={`ladder-step ${currentRound === 0 ? 'active' : currentRound > 0 ? 'done' : ''}`}>
                Top {Math.max(1, Math.ceil((Number(quiz.initialParticipantCount) || 0) * 0.1))}
              </span>
            )}
            <span className={`ladder-step ${currentRound === ((Number(quiz.initialParticipantCount) || 0) > 40 ? 1 : 0) ? 'active' : currentRound > ((Number(quiz.initialParticipantCount) || 0) > 40 ? 1 : 0) ? 'done' : ''}`}>Top 4</span>
            <span className={`ladder-step ${currentRound === ((Number(quiz.initialParticipantCount) || 0) > 40 ? 2 : 1) ? 'active' : currentRound > ((Number(quiz.initialParticipantCount) || 0) > 40 ? 2 : 1) ? 'done' : ''}`}>Top 2</span>
            <span className={`ladder-step ${currentRound >= rounds - 1 ? 'active' : ''}`}>Winner</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12, fontSize: 12 }}>
            <Badge tone="info"><Users size={11} /> {state.participants.filter((person) => !person.kicked && person.active !== false).length} still competing</Badge>
            <Badge tone="neutral">{quiz.questionsPerRound} questions this round</Badge>
            <Badge tone={phase === 'result' ? 'success' : 'info'}>{advancementText(state)}</Badge>
          </div>
          {phase === 'result' && state.participants.some((person) => !person.kicked && person.active !== false) && (
            <div style={{ marginTop: 10, fontSize: 11.5, color: 'var(--muted)' }}>
              Projected to advance: {state.participants
                .filter((person) => !person.kicked && person.active !== false)
                .sort((a, b) => b.roundScore - a.roundScore || a.joinedAt - b.joinedAt)
                .slice(0, advancementLimit(state))
                .map((person) => person.name)
                .join(', ') || '—'}
            </div>
          )}
          {(Number(quiz.initialParticipantCount) || 0) <= 40 && (
            <div className="text-muted" style={{ fontSize: 11, marginTop: 8 }}>
              40 or fewer players: top 4 → top 2 → final winner in round 3.
            </div>
          )}
        </Card>
      )}

      {canManageAI && (
        <Card style={{ marginBottom: 18 }}>
          <div className="section-head">
            <h2><Bot size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> AI players</h2>
            <Badge tone="violet">{aiPlayers.length} added</Badge>
          </div>
          <p className="text-muted" style={{ fontSize: 12.5, marginTop: 0 }}>
            Add bots to fill empty seats before kickoff. They join the same randomized questions as human players and answer automatically at the chosen accuracy.
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label style={{ display: 'grid', gap: 5, fontSize: 11, fontWeight: 800, color: 'var(--muted)' }}>
              Number of bots
              <input
                type="number"
                min="1"
                max="20"
                value={aiCount}
                onChange={(event) => setAiCount(event.target.value)}
                style={{ width: 110 }}
              />
            </label>
            <label style={{ display: 'grid', gap: 5, fontSize: 11, fontWeight: 800, color: 'var(--muted)' }}>
              Accuracy
              <select
                value={aiAccuracy}
                onChange={(event) => setAiAccuracy(Number(event.target.value))}
                style={{ width: 140 }}
              >
                <option value={40}>40% — easy</option>
                <option value={70}>70% — balanced</option>
                <option value={95}>95% — expert</option>
              </select>
            </label>
            <Button
              onClick={() => action('add-ai', { count: Number(aiCount), accuracy: Number(aiAccuracy) }, 'add-ai')}
              loading={busy === 'add-ai'}
            >
              <Bot size={15} /> Add AI players
            </Button>
            {aiPlayers.length > 0 && (
              <Button
                variant="ghost"
                onClick={() => {
                  if (window.confirm(`Remove all ${aiPlayers.length} AI players from this quiz?`)) {
                    action('remove-all-ai', {}, 'remove-all-ai')
                  }
                }}
                loading={busy === 'remove-all-ai'}
              >
                Remove all AI
              </Button>
            )}
          </div>
          {aiPlayers.length > 0 && (
            <div className="chip-row" style={{ marginTop: 12 }}>
              {aiPlayers.map((person) => (
                <Badge key={person.id} tone="info"><Bot size={11} /> {person.name} · {person.aiAccuracy}%</Badge>
              ))}
            </div>
          )}
        </Card>
      )}

      <div className="control-bar">
        {!isLive && !paused && status !== 'completed' && (
          <>
            <Button onClick={() => action('start')} loading={busy === 'start'}><Play size={16} /> Start quiz</Button>
            <Button variant="ghost" onClick={() => action('registration', { open: !quiz.registrationOpen })} loading={busy === 'registration'}>
              {quiz.registrationOpen ? 'Close registration' : 'Open registration'}
            </Button>
          </>
        )}
        {isLive && phase === 'question' && <>
          <Button onClick={() => action('reveal')} loading={busy === 'reveal'} disabled={state.answeredCount > 0 && state.answeredCount >= state.totalParticipants} title="Reveal the answer to every participant"><Eye size={16} /> Reveal all</Button>
          <Button variant="warning" onClick={() => action('pause')} loading={busy === 'pause'}><Pause size={16} /> Pause</Button>
        </>}
        {paused && <Button variant="success" onClick={() => action('resume')} loading={busy === 'resume'}><PlayCircle size={16} /> Resume</Button>}
        {isLive && phase === 'result' && !quiz.settings.autoProgression && (
          <Button onClick={() => action('next')} loading={busy === 'next'}>
            <SkipForward size={16} /> {competitive && quiz.roundComplete
              ? (currentRound >= rounds - 1 ? 'Finish tournament' : `Advance to round ${currentRound + 2}`)
              : 'Next question'}
          </Button>
        )}
        {isLive && phase === 'result' && quiz.settings.autoProgression && nextRemaining !== null && (
          <Badge tone="info"><Clock3 size={12} /> Auto-advance in {Math.ceil(nextRemaining / 1000)}s</Badge>
        )}
        {(isLive || paused) && <Button variant="danger" onClick={() => action('end')} loading={busy === 'end'}><Square size={15} /> End quiz</Button>}
        {status === 'completed' && <Badge tone="violet"><Trophy size={12} /> Competition completed</Badge>}
        <span className="play-badge" style={{ background: connected ? 'var(--success-soft)' : 'var(--danger-soft)', color: connected ? 'var(--success)' : 'var(--danger)' }}>
          {connected ? '● Connected' : '● Reconnecting'}
        </span>
      </div>

      <div className="host-metrics">
        <div className="metric"><strong>{state.totalParticipants}</strong><span>Registered</span></div>
        <div className="metric"><strong style={{ color: 'var(--success)' }}>{state.answeredCount}</strong><span>Answered current</span></div>
        <div className="metric"><strong style={{ color: 'var(--warning)' }}>{state.waitingCount}</strong><span>Still waiting</span></div>
        {competitive && <div className="metric"><strong style={{ color: 'var(--accent)' }}>{state.participants.filter((person) => !person.kicked && person.active !== false).length}</strong><span>Still competing</span></div>}
      </div>

      <div className="host-grid">
        <div>
          <Card style={{ marginBottom: 18 }}>
            <div className="section-head">
              <h2><Radio size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> {competitive ? 'Current round question' : 'Current question'}</h2>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {competitive && <Badge tone="violet">Round {quiz.roundNumber} of {rounds}</Badge>}
                <Badge tone={phase === 'result' ? 'violet' : 'info'}>
                  {paused ? 'Paused' : phase === 'question' ? 'Live' : phase === 'result' ? 'Results revealed' : status === 'completed' ? 'Finished' : phase}
                </Badge>
              </div>
            </div>
            {state.question ? (
              <>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
                  <span className="q-number">{competitive ? state.question.position - (currentRound * (quiz.questionsPerRound || 1)) : state.question.position}</span>
                  {competitive && <Badge tone="neutral">Question {quiz.questionNumberInRound} of {quiz.questionsPerRound}</Badge>}
                  {state.question.special && <Badge tone="special"><Sparkles size={11} /> BONUS · {state.question.bonusMultiplier || 2}X POINTS</Badge>}
                  <Badge tone="neutral">{state.question.basePoints} base pts</Badge>
                  {phase === 'question' && remaining !== null && <Badge tone={remaining < 10000 ? 'danger' : 'success'}><Clock3 size={11} /> {formatTime(remaining)}</Badge>}
                </div>
                <div className="host-question">{state.question.text}</div>
                <div className="preview-options" style={{ marginTop: 12 }}>
                  {state.question.options.map((option, index) => (
                    <div className="preview-option" key={option.id}><span className="dot">{String.fromCharCode(65 + index)}</span>{option.text}</div>
                  ))}
                </div>
                <div className="host-answer">
                  <CheckCircle2 size={15} />
                  <span>Correct answer</span>
                  <strong>{state.question.correctAnswer || '—'}</strong>
                </div>
                <p className="text-muted" style={{ fontSize: 11, marginTop: 8 }}>
                  Only you can see these answers until you reveal them. Answered players can be revealed one-by-one in the participants list.
                </p>
                {state.participants.length > 0 && (
                  <div className="audience-questions">
                    <div className="variant-title">
                      Question and correct answer for everyone attending — {competitive ? `round ${quiz.roundNumber}, question ${quiz.questionNumberInRound}` : `question ${(state.quiz.currentQuestion ?? 0) + 1}`}
                    </div>
                    <div className="data-table-wrap">
                      <table className="data-table audience-table">
                        <thead>
                          <tr>
                            <th>Participant</th>
                            <th>Their question</th>
                            <th>Correct answer</th>
                            <th>Their answer</th>
                          </tr>
                        </thead>
                        <tbody>
                          {state.participants.map((person) => (
                            <tr key={person.id}>
                              <td>
                                <strong>{person.name}</strong>
                                <div className="mono text-muted" style={{ fontSize: 10 }}>{person.participantId}</div>
                              </td>
                              <td style={{ minWidth: 220 }}>{person.questionText || '—'}</td>
                              <td><Badge tone="success">{person.correctAnswer || '—'}</Badge></td>
                              <td>
                                {person.currentAnswer
                                  ? <>
                                      {person.currentAnswer}{' '}
                                      <Badge tone={person.currentStatus === 'correct' ? 'success' : 'danger'}>{person.currentStatus}</Badge>
                                    </>
                                  : <Badge tone="neutral">{person.answeredCurrent ? 'Submitted' : 'Waiting'}</Badge>}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <p className="text-muted" style={{ fontSize: 13 }}>No question is active. Start the quiz when your participants are ready.</p>
            )}
          </Card>

          {resultCards.map((cardResult) => (
            <Card key={cardResult.questionId} style={{ marginTop: 18 }}>
              <div className="section-head">
                <h2><CheckCircle2 size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> {competitive
                  ? `Round ${cardResult.roundNumber || 1} · Question ${cardResult.questionNumberInRound || 1} results`
                  : `Question ${cardResult.questionNumber} results`}</h2>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {cardResult.roundComplete && <Badge tone="violet">Round complete</Badge>}
                  <Badge tone={cardResult.special ? 'special' : 'neutral'}>{cardResult.special ? `${cardResult.bonusMultiplier || 2}X POINTS` : 'NORMAL'}</Badge>
                </div>
              </div>
              <div style={{ fontSize: 12.5, marginBottom: 8 }}>{cardResult.questionText}</div>
              <div className="chip-row" style={{ marginBottom: 12 }}>
                <Badge tone="success">{cardResult.correctCount} correct</Badge>
                <Badge tone="danger">{cardResult.incorrectCount} incorrect</Badge>
                <Badge tone="neutral">{cardResult.unansweredCount} unanswered</Badge>
              </div>
              <div className="data-table-wrap">
                <table className="data-table" style={{ minWidth: 500 }}>
                  <thead><tr><th>Rank</th><th>Participant</th><th>ID</th><th>Status</th><th>Position</th><th>Points</th></tr></thead>
                  <tbody>
                    {cardResult.entries.map((entry) => (
                      <tr key={entry.participantId}>
                        <td>#{entry.rank}</td><td>{entry.name}</td><td className="mono">{entry.participantId}</td>
                        <td><Badge tone={entry.status === 'correct' ? 'success' : entry.status === 'incorrect' ? 'danger' : 'neutral'}>{entry.status}</Badge></td>
                        <td>{entry.answerOrder ? `#${entry.answerOrder}` : '—'}</td><td className="score-strong">{entry.earnedPoints}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}

          {state.final && (
            <Card style={{ marginTop: 18 }}>
              <div className="section-head"><h2><Trophy size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Final standings</h2><Button size="sm" onClick={() => setShowResults(true)}>View full results</Button></div>
              {competitive && state.final.winner && (
                <div className="winner-banner">
                  <Trophy size={18} /> <strong>{state.final.winner.name}</strong> wins the tournament
                  <span>{state.final.winner.totalScore} total pts · {state.final.roundsPlayed} rounds</span>
                </div>
              )}
              {state.final.podium.map((winner) => (
                <div className="participant-row" key={winner.participantId}>
                  <span className={`rank-badge rank-${winner.rank}`}>#{winner.rank}</span>
                  <strong>{winner.name}</strong>{winner.isAI && <Badge tone="violet"><Bot size={10} /> AI</Badge>}<span className="mono text-muted">{winner.participantId}</span>
                  {competitive && <Badge tone={winner.rank === 1 ? 'warning' : 'neutral'}>{winner.rank === 1 ? 'Winner' : `Reached R${winner.roundReached || 1}`}</Badge>}
                  <strong style={{ marginLeft: 'auto' }}>{winner.totalScore} pts</strong>
                </div>
              ))}
            </Card>
          )}
        </div>

        <div>
          <Card style={{ marginBottom: 18 }}>
            <div className="section-head"><h2><Users size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Participants</h2><Badge tone="info">{state.participants.length}</Badge></div>
            {state.participants.length === 0 ? (
              <p className="text-muted" style={{ fontSize: 12.5 }}>No one has registered yet. Share the access code to get started.</p>
            ) : (
              <div style={{ maxHeight: 420, overflowY: 'auto' }}>
                {state.participants.map((person) => (
                  <div className={`participant-row ${person.kicked ? 'kicked' : ''}`} key={person.id}>
                    <div className="avatar">{person.name.charAt(0).toUpperCase()}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 12.5 }}>
                        {person.name} {person.isAI && <Badge tone="violet"><Bot size={10} /> AI · {person.aiAccuracy}%</Badge>}
                      </div>
                      <div className="mono text-muted" style={{ fontSize: 10.5 }}>{person.participantId}</div>
                      {competitive && (
                        <div style={{ marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          <Badge tone={person.active === false ? 'danger' : 'success'}>{participantStageLabel(person)}</Badge>
                          <Badge tone="neutral">{person.roundScore} this round</Badge>
                        </div>
                      )}
                      {person.violationCount > 0 && (
                        <div style={{ marginTop: 3, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          <Badge tone="danger">⚠ {person.violationCount} infraction{person.violationCount > 1 ? 's' : ''}</Badge>
                          {person.barredCurrent && <Badge tone="warning">Barred Q{(state.quiz.currentQuestion ?? 0) + 1}</Badge>}
                        </div>
                      )}
                      {person.questionText && (
                        <div className="text-muted" style={{ fontSize: 10.5, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220 }} title={person.questionText}>
                          Q: {person.questionText}
                        </div>
                      )}
                      {person.correctAnswer && (
                        <div className="text-muted" style={{ fontSize: 10.5, marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 220, color: 'var(--success)' }} title={person.correctAnswer}>
                          A: {person.correctAnswer}
                        </div>
                      )}
                    </div>
                    <div className={`progress-dot ${person.answeredCurrent ? 'done' : ''}`} title={person.answeredCurrent ? 'Answered' : 'Waiting'} />
                    {phase === 'question' && person.answeredCurrent && !person.revealedCurrent && (
                      <Button
                        variant="soft"
                        size="xs"
                        loading={busy === `reveal-${person.id}`}
                        title={`Show the result only to ${person.name}`}
                        onClick={() => action('reveal-player', { participantId: person.participantId }, `reveal-${person.id}`)}
                      >
                        <Eye size={12} /> Reveal
                      </Button>
                    )}
                    {person.revealedCurrent && person.currentStatus && (
                      <Badge tone={person.currentStatus === 'correct' ? 'success' : 'danger'}>{person.currentStatus}</Badge>
                    )}
                    {person.kicked ? (
                      <Badge tone="danger">Kicked</Badge>
                    ) : canManageAI && person.isAI ? (
                      <Button
                        variant="danger"
                        size="xs"
                        loading={busy === `remove-ai-${person.id}`}
                        title={`Remove ${person.name} from this quiz`}
                        onClick={() => {
                          if (window.confirm(`Remove AI player ${person.name} (${person.participantId})?`)) {
                            action('remove-ai', { participantId: person.participantId }, `remove-ai-${person.id}`)
                          }
                        }}
                      >
                        Remove
                      </Button>
                    ) : (
                      <Button
                        variant="danger"
                        size="xs"
                        loading={busy === `kick-${person.id}`}
                        title={`Remove ${person.name} from this quiz`}
                        onClick={() => {
                          if (window.confirm(`Kick ${person.name} (${person.participantId}) from this quiz? They will not be able to answer or appear in results.`)) {
                            action('kick', { participantId: person.participantId }, `kick-${person.id}`)
                          }
                        }}
                      >
                        Kick
                      </Button>
                    )}
                    <strong style={{ fontSize: 12 }}>{person.totalScore}</strong>
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card style={{ marginBottom: 18 }}>
            <div className="section-head">
              <h2><ShieldAlert size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Proctoring flags</h2>
              <Badge tone={state.violations?.length ? 'danger' : 'neutral'}>{state.violations?.length || 0}</Badge>
            </div>
            {!state.violations?.length ? (
              <p className="text-muted" style={{ fontSize: 12.5 }}>
                {quiz.antiCheatEnabled
                  ? 'No tab or window switches detected. Players who leave a live question are flagged here automatically.'
                  : 'Punishment is disabled for this casual quiz, so leaving the quiz is neither logged nor penalized.'}
              </p>
            ) : (
              <div className="data-table-wrap">
                <table className="data-table violation-table">
                  <thead>
                    <tr><th>Participant</th><th>ID</th><th>Mistake</th><th>Question</th><th>Punishment</th><th>Time</th><th>Action</th></tr>
                  </thead>
                  <tbody>
                    {state.violations.map((item) => (
                      <tr key={item.id}>
                        <td><strong>{item.name}</strong></td>
                        <td className="mono">{item.participantId}</td>
                        <td>
                          <div style={{ color: 'var(--danger)', fontWeight: 700 }}>{item.mistake}</div>
                          <div className="text-muted" style={{ fontSize: 10.5 }}>{item.detail}</div>
                        </td>
                        <td>Q{item.round}</td>
                        <td><Badge tone="warning">{item.punishment}</Badge></td>
                        <td className="text-muted" style={{ fontSize: 10.5 }}>{new Date(item.createdAt).toLocaleTimeString()}</td>
                        <td>
                          {item.kicked ? (
                            <Badge tone="danger">Kicked</Badge>
                          ) : (
                            <Button
                              variant="danger"
                              size="xs"
                              loading={busy === `kick-flag-${item.participantId}`}
                              onClick={() => {
                                if (window.confirm(`Kick ${item.name} (${item.participantId}) from this quiz?`)) {
                                  action('kick', { participantId: item.participantId }, `kick-flag-${item.participantId}`)
                                }
                              }}
                            >
                              Kick
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <div className="section-head"><h2><Ticket size={16} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Quick guide</h2></div>
            <ol style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.9, margin: 0, paddingLeft: 18 }}>
              <li>Share the access code above.</li>
              <li>Confirm participants have joined, then click <strong>Start quiz</strong>.</li>
              <li>Each player gets a different order. Bonus questions stay in their bonus positions.</li>
              <li>Answers stay hidden until everyone answers, the timer ends, or you press <strong>Reveal all</strong>. You can also reveal privately to one player.</li>
              <li>
                {quiz.antiCheatEnabled
                  ? 'Leaving the quiz during a live question forfeits all points on that question and bars the next question. Offences appear in Proctoring flags.'
                  : 'Punishment is off for this casual quiz — leaving the quiz has no penalty and creates no violation log.'}
              </li>
              {competitive && (
                <>
                  <li>Each round has {quiz.questionsPerRound} fresh questions. Only that round's score decides who advances: {advancementText(state)}.</li>
                  <li>With more than 40 players the ladder is top 10% → top 4 → top 2 → winner. With 40 or fewer it is top 4 → top 2 → winner in round 3.</li>
                </>
              )}
              <li>Add <strong>AI players</strong> before starting to fill empty seats; each bot answers automatically at its configured accuracy.</li>
              <li>Use <strong>Kick</strong> to remove a participant entirely. Advance manually or let auto-progression handle it.</li>
              <li>End the quiz to publish the final leaderboard.</li>
            </ol>
          </Card>
        </div>
      </div>

      <Modal open={showResults} onClose={() => setShowResults(false)} title="Final leaderboard" size="lg" footer={<Button variant="ghost" onClick={() => setShowResults(false)}>Close</Button>}>
        {state.final && <>
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Rank</th><th>Name</th><th>ID</th>
                  {competitive && <><th>Outcome</th><th>Round</th></>}
                  <th>Total Points</th><th>Correct</th><th>Time</th>
                </tr>
              </thead>
              <tbody>
                {state.final.participants.map((person) => (
                  <tr key={person.participantId}>
                    <td><span className={`rank-badge rank-${person.rank}`}>#{person.rank}</span></td>
                    <td>{person.name} {person.isAI && <Badge tone="violet">AI</Badge>}</td><td className="mono">{person.participantId}</td>
                    {competitive && <>
                      <td><Badge tone={person.outcome === 'winner' ? 'warning' : person.outcome === 'eliminated' ? 'danger' : 'success'}>{person.outcome}</Badge></td>
                      <td>R{person.roundReached || 1}</td>
                    </>}
                    <td className="score-strong">{person.totalScore}</td><td>{person.correct}</td><td>{formatTime(person.completionTimeMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button style={{ marginTop: 16 }} onClick={() => navigate(`/results/${id}`)}>Open full results page</Button>
        </>}
      </Modal>
    </>
  )
}

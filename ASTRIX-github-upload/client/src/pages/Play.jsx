import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Trophy, CheckCircle2, XCircle, Clock3, Sparkles, Radio, ArrowRight, ShieldAlert, Volume2, VolumeX } from 'lucide-react'
import { api } from '../api.js'
import { useQuizSocket } from '../hooks/useQuizSocket.js'
import { applyPlayerTheme } from '../theme.js'
import { playCorrect, startMusic, stopMusic, toggleMuted, isMuted, unlockAudio } from '../audio.js'
import { PlayerIcon } from '../components/AppIcon.jsx'
import { Button, Badge, formatTime } from '../components/UI.jsx'

const LETTERS = ['A', 'B', 'C', 'D']
const MODE_COMPETITIVE = 'competitive'

function PublicHeader({ participant, score, roundScore, competitive, muted, onToggleMute }) {
  return (
    <div className="play-top">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <PlayerIcon size={28} />
        <div>
          <div style={{ color: '#fff', fontWeight: 800, fontSize: 15 }}>{participant?.name || 'Participant'}</div>
          <div style={{ color: '#aeb5db', fontSize: 11, fontFamily: 'monospace' }}>{participant?.participantId}</div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <div className="play-badge"><Trophy size={14} style={{ verticalAlign: '-2px' }} /> Total score: <strong style={{ color: '#fff' }}>{score ?? 0}</strong></div>
        {competitive && <div className="play-badge">Round score: <strong style={{ color: '#fff' }}>{roundScore ?? 0}</strong></div>}
        <button className="icon-btn icon-btn-dark" onClick={onToggleMute} title={muted ? 'Unmute music and sounds' : 'Mute music and sounds'} aria-label={muted ? 'Unmute' : 'Mute'}>
          {muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
        </button>
      </div>
    </div>
  )
}

function effectiveRounds(quiz) {
  if (quiz?.mode !== MODE_COMPETITIVE) return 1
  const initial = Number(quiz.initialParticipantCount) || 0
  return initial > 0 && initial <= 40 ? 3 : Number(quiz.roundCount) || 4
}

function advancementText(quiz, roundIndex) {
  if (quiz?.mode !== MODE_COMPETITIVE) return ''
  const initial = Number(quiz.initialParticipantCount) || 0
  if (roundIndex >= effectiveRounds(quiz) - 1) return 'Final round — the winner is decided here'
  if (roundIndex === 0) {
    return initial > 40
      ? `Top ${Math.max(1, Math.ceil(initial * 0.1))} advance (10%)`
      : 'Top 4 advance'
  }
  const smallField = initial > 0 && initial <= 40
  if (roundIndex === 1) return smallField ? 'Top 2 advance' : 'Top 4 advance'
  if (roundIndex === 2) return smallField ? 'Final round — highest score wins' : 'Top 2 advance'
  return 'Top 2 advance'
}

function roundScoreText(scores) {
  if (!Array.isArray(scores) || scores.length === 0) return '—'
  return scores.map((score, index) => `R${index + 1}: ${score}`).join(' · ')
}

export default function Play() {
  const { token } = useParams()
  const navigate = useNavigate()
  const [state, setState] = useState(null)
  const [selected, setSelected] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [localError, setLocalError] = useState('')
  const [now, setNow] = useState(Date.now())
  const [quizId, setQuizId] = useState(null)
  const [muted, setMuted] = useState(isMuted())
  const offsetRef = useRef(0)
  const chimeRef = useRef(null)
  const reportedRoundRef = useRef(-1)

  const phase = state?.quiz?.status === 'completed' ? 'ended' : (state?.quiz?.phase || 'loading')
  const activeRound = phase === 'question' && state?.quiz?.status === 'active'
    ? (state?.quiz?.questionNumber ?? 0) - 1
    : -1

  useEffect(() => {
    if (!token) return
    api(`/play/${token}/identity`)
      .then((identity) => setQuizId(identity.quizId))
      .catch(() => setLocalError('Your participant session could not be verified. Please rejoin.'))
  }, [token])

  const onState = useCallback((next) => {
    setState(next)
    offsetRef.current = (next.serverNow || Date.now()) - Date.now()
    if (next.quiz?.theme) applyPlayerTheme(next.quiz.theme)
    if (next.quiz?.status === 'completed') setSelected(null)
  }, [])

  const { connected, error: socketError } = useQuizSocket({
    quizId,
    role: 'participant',
    token,
    onState,
  })

  // Proctoring: report leaving the quiz tab or switching windows while a
  // question is live. sendBeacon/keepalive lets the report survive unload.
  useEffect(() => {
    if (activeRound < 0 || !token || state?.ban || state?.quiz?.antiCheatEnabled === false) return undefined
    const report = (type, detail) => {
      if (reportedRoundRef.current === activeRound) return
      reportedRoundRef.current = activeRound
      const payload = JSON.stringify({ type, detail })
      const url = `/api/play/${encodeURIComponent(token)}/violation`
      try {
        if (navigator.sendBeacon) {
          const sent = navigator.sendBeacon(url, new Blob([payload], { type: 'application/json' }))
          if (sent) return
        }
        fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: true,
        }).catch(() => {})
      } catch {
        /* best effort — the server revalidates the active round */
      }
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        report('tab_switch', `Left the quiz tab during question ${activeRound + 1}.`)
      }
    }
    const onBlur = () => report('window_blur', `Switched to another window during question ${activeRound + 1}.`)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
    }
  }, [activeRound, token, state?.ban, state?.quiz?.antiCheatEnabled])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 200)
    return () => clearInterval(timer)
  }, [])

  // Music is created only after the browser has seen a gesture (the
  // registration button unlocks it); a one-time listener covers refreshes.
  useEffect(() => {
    const unlock = () => {
      unlockAudio()
      startMusic(state?.quiz?.phase === 'question' ? 'question' : 'lobby')
    }
    window.addEventListener('pointerdown', unlock, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unlock)
      stopMusic()
    }
  }, [state?.quiz?.phase])

  useEffect(() => {
    const quiz = state?.quiz
    if (!quiz || quiz.status === 'completed' || quiz.status === 'draft' || quiz.audio?.musicEnabled === false) {
      stopMusic()
      return
    }
    startMusic(quiz.phase === 'question' ? 'question' : 'lobby')
  }, [state?.quiz?.phase, state?.quiz?.status, state?.quiz?.audio?.musicEnabled])

  useEffect(() => {
    const result = state?.result
    if (!result || state?.quiz?.audio?.soundEnabled === false) return
    if (chimeRef.current === result.questionId) return
    chimeRef.current = result.questionId
    const mine = result.entries?.find((entry) => entry.participantId === state.participant?.participantId)
    if (mine?.status === 'correct') playCorrect()
  }, [state?.result, state?.participant?.participantId, state?.quiz?.audio?.soundEnabled])

  // Answers go through the REST endpoint; the server computes the score and
  // broadcasts the authoritative state to every participant over Socket.IO.
  const submitAnswer = async (optionId) => {
    if (submitting) return
    if (state?.ban) {
      setLocalError('You are barred from answering this question because you left the quiz during the previous question.')
      return
    }
    unlockAudio()
    setSubmitting(true)
    setLocalError('')
    try {
      await api(`/play/${token}/answer`, { method: 'POST', body: { optionId } })
    } catch (err) {
      setLocalError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  const serverNow = now + offsetRef.current
  const timing = state?.timing || {}
  const remaining = timing.deadline ? Math.max(0, timing.deadline - serverNow) : null
  const durationMs = timing.durationMs || 1
  const fraction = remaining === null ? null : Math.min(1, Math.max(0, remaining / durationMs))
  const low = remaining !== null && remaining <= 10000

  const myEntry = useMemo(() => {
    if (!state?.result || !state.participant) return null
    return state.result.entries.find((entry) => entry.participantId === state.participant.participantId) || null
  }, [state])

  const handleMute = () => setMuted(toggleMuted())

  if (state?.error) {
    return (
      <div className="public-shell">
        <PublicHeader muted={muted} onToggleMute={handleMute} />
        <div className="public-wrap">
          <div className="glass-card center">
            <ShieldAlert size={44} style={{ color: '#fbbf24' }} />
            <h1 style={{ marginTop: 14 }}>Session issue</h1>
            <p className="sub">{state.error}</p>
            <Button onClick={() => navigate('/join')} style={{ marginTop: 14 }}>Back to join page</Button>
          </div>
        </div>
      </div>
    )
  }

  if (!state) {
    return (
      <div className="public-shell">
        <div className="public-wrap">
          <div className="glass-card center">
            {localError ? (
              <>
                <ShieldAlert size={42} style={{ color: '#fbbf24' }} />
                <h2 style={{ marginTop: 14 }}>Unable to join</h2>
                <p className="sub">{localError}</p>
                <Button style={{ marginTop: 14 }} onClick={() => navigate('/join')}>Back to join page</Button>
              </>
            ) : (
              <>
                <div className="waiting-spinner" />
                <h2>Connecting to the quiz arena…</h2>
                <p className="sub">Syncing with the organizer's server.</p>
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  const showQuestion = phase === 'question' && !state.ban
  const submitted = Boolean(state.myAnswer)
  const question = state.question
  const competitive = state.quiz?.mode === MODE_COMPETITIVE
  const finalMe = state.final?.participants?.find((person) => person.participantId === state.participant?.participantId) || null

  return (
    <div className="public-shell">
      <div className="public-wrap">
        <PublicHeader
          participant={state.participant}
          score={state.participant?.totalScore}
          roundScore={state.participant?.roundScore}
          competitive={competitive}
          muted={muted}
          onToggleMute={handleMute}
        />
        {socketError && <div className="public-error">{socketError}</div>}
        {localError && <div className="public-error">{localError}</div>}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14 }}>
          <span className="play-badge" style={{ color: connected ? '#86efac' : '#fca5a5' }}>
            <span className="live-dot" style={{ display: 'inline-block', marginRight: 6, background: connected ? '#22c55e' : '#ef4444' }} />
            {connected ? 'Live' : 'Reconnecting…'}
          </span>
          <span className="play-badge">{state.quiz.title}</span>
          <span className="play-badge">
            {competitive ? `Tournament · R${Math.min(state.quiz.roundNumber, effectiveRounds(state.quiz))}/${effectiveRounds(state.quiz)}` : 'Casual quiz'}
          </span>
        </div>

        {competitive && state.qualification?.status === 'qualified' && phase !== 'ended' && (
          <div className="glass-card proctor-ban-card" style={{ borderColor: 'rgba(134,239,172,0.45)' }}>
            <Trophy size={38} style={{ color: '#86efac' }} />
            <h2 style={{ marginTop: 10 }}>You advanced from round {state.qualification.round}!</h2>
            <p className="sub" style={{ marginTop: 6 }}>
              Only this round's score counted. Your round-score ledger is shown at the top — keep going.
            </p>
          </div>
        )}

        {competitive && phase === 'eliminated' && (
          <div className="glass-card proctor-ban-card">
            <Trophy size={42} style={{ color: '#fbbf24' }} />
            <h2 style={{ marginTop: 12 }}>Your run ended in round {state.qualification?.round || state.participant?.eliminatedRound || '?'}</h2>
            <p className="sub" style={{ marginTop: 6 }}>
              You did not make the cut on this round's score. Your total points and round history are still saved — wait for the organizer to publish the final leaderboard.
            </p>
          </div>
        )}

        {state.ban && phase === 'question' && (
          <div className="glass-card proctor-ban-card">
            <ShieldAlert size={42} style={{ color: '#fbbf24' }} />
            <h2 style={{ marginTop: 12 }}>You are barred from this question</h2>
            <p className="sub" style={{ marginTop: 6 }}>{state.ban.mistake} was recorded during question {state.ban.round}.</p>
            <div className="proctor-ban-punishment">
              <strong>Punishment:</strong> {state.ban.punishment}
            </div>
            <p className="sub" style={{ marginTop: 10 }}>
              You will rejoin the competition at question {state.ban.barredUntilRound}.
            </p>
          </div>
        )}

        {phase === 'registration' && (
          <div className="glass-card waiting-box">
            <div className="waiting-spinner" />
            <h2>You're in, {state.participant?.name}!</h2>
            <p>Waiting for the organizer to start the quiz. Your ID <span className="mono" style={{ color: 'var(--player-text)' }}>{state.participant?.participantId}</span> is reserved.</p>
            <div className="quiz-brief">
              <div className="quiz-brief-title"><Trophy size={15} /><strong>{state.quiz.title}</strong></div>
              <div className="quiz-brief-meta">
                {competitive
                  ? `${effectiveRounds(state.quiz)} rounds · ${state.quiz.questionsPerRound} fresh questions per round · ${state.quiz.totalQuestions} total`
                  : `${state.quiz.totalQuestions} questions`} · {state.quiz.category || 'General'}
              </div>
              {state.quiz.description && <p className="quiz-brief-text">{state.quiz.description}</p>}
              {state.quiz.instructions && (
                <>
                  <div className="quiz-brief-label">Organizer instructions</div>
                  <p className="quiz-brief-text">{state.quiz.instructions}</p>
                </>
              )}
              {competitive ? (
                <>
                  <div className="quiz-brief-label">Tournament rules</div>
                  <p className="quiz-brief-text">
                    Each round uses fresh questions. Only this round's score decides who advances. With more than 40 players: top 10% → top 4 → top 2 → winner. With 40 or fewer: top 4 → top 2 → winner in round 3.
                  </p>
                </>
              ) : (
                <>
                  <div className="quiz-brief-label">Bonus questions</div>
                  <div className="chip-row">
                    {state.quiz.bonusQuestions?.length
                      ? state.quiz.bonusQuestions.map((position) => <Badge key={position} tone="special">Q{position} · BONUS</Badge>)
                      : <span className="quiz-brief-text">None in this quiz</span>}
                  </div>
                </>
              )}
              <p className="quiz-brief-text" style={{ marginTop: 10 }}>
                {state.quiz.antiCheatEnabled
                  ? 'Leaving the quiz during a live question forfeits all points for that question and bars you from the next one.'
                  : 'Punishment is off for this casual quiz — leaving the quiz has no penalty.'}
              </p>
            </div>
            <div className="alert alert-info" style={{ display: 'inline-flex', marginTop: 20, background: 'var(--player-soft)', color: 'var(--player-text)', border: '1px solid var(--player-border)' }}>
              <Clock3 size={17} /> The countdown starts for everyone at the same time.
            </div>
          </div>
        )}

        {phase === 'paused' && (
          <div className="glass-card waiting-box">
            <div style={{ fontSize: 40 }}>⏸️</div>
            <h2>Quiz paused</h2>
            <p>The organizer has paused the competition. Your answers and score are safe — nothing is lost.</p>
          </div>
        )}

        {showQuestion && question && (
          <div className={`glass-card ${question.special ? 'special-question-card' : ''}`}>
            {question.special && (
              <div className="special-strip">
                <Sparkles size={18} color="#fbbf24" />
                <strong>BONUS QUESTION</strong>
                <Badge tone="warning">{question.bonusMultiplier || 2}X POINTS</Badge>
                <span style={{ color: '#fde68a', fontSize: 12, marginLeft: 'auto' }}>Up to {question.basePoints * (question.bonusMultiplier || 2)} points</span>
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div>
                <div className="eyebrow" style={{ color: 'var(--player-text)' }}>
                  {competitive
                    ? `Round ${state.quiz.roundNumber}/${effectiveRounds(state.quiz)} · Question ${state.quiz.questionNumberInRound}/${state.quiz.questionsPerRound}`
                    : `Question ${question.position} of ${state.quiz.totalQuestions}`}
                </div>
                <div style={{ color: '#aeb5db', fontSize: 12 }}>
                  Base points: <strong style={{ color: '#fff' }}>{question.basePoints}</strong>{question.special && ` · ${question.bonusMultiplier || 2}X points active`}
                  {competitive && ` · ${advancementText(state.quiz, state.quiz.roundNumber - 1)}`}
                </div>
              </div>
              {timing.timerEnabled && remaining !== null && (
                <div className={`timer-wrap ${low ? 'timer-low' : ''}`} style={{ margin: 0 }}>
                  <div className="timer-ring">
                    <svg width="66" height="66">
                      <circle className="timer-track" cx="33" cy="33" r="28" fill="none" strokeWidth="5" />
                      <circle
                        className="timer-progress"
                        cx="33" cy="33" r="28" fill="none" strokeWidth="5" strokeLinecap="round"
                        strokeDasharray={2 * Math.PI * 28}
                        strokeDashoffset={2 * Math.PI * 28 * (1 - (fraction ?? 0))}
                      />
                    </svg>
                    <div className="timer-num">{Math.ceil(remaining / 1000)}</div>
                  </div>
                  <div>
                    <div style={{ color: '#fff', fontWeight: 700, fontSize: 12 }}>{low ? 'Hurry up!' : 'Time remaining'}</div>
                    <div className="timer-bar" style={{ width: 120, marginTop: 6 }}>
                      <div className="timer-bar-fill" style={{ width: `${(fraction ?? 0) * 100}%` }} />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {question.image && <img src={question.image} alt="Question" style={{ maxWidth: '100%', maxHeight: 240, borderRadius: 14, margin: '16px 0' }} />}
            <div className="question-text">{question.text}</div>

            {submitted ? (
              <div className="waiting-box">
                <div className="waiting-spinner" />
                <h2><CheckCircle2 size={24} style={{ verticalAlign: '-4px', color: '#86efac' }} /> Answer submitted successfully!</h2>
                <p>{state.result ? 'Your organizer has revealed your result privately.' : 'Waiting for other participants… Results will appear for everyone at the same time.'}</p>
                <div style={{ marginTop: 18, fontSize: 12, color: '#aeb5db' }}>
                  Your answer: <strong style={{ color: '#fff' }}>{state.myAnswer.selectedText}</strong>
                </div>
              </div>
            ) : (
              <>
                <div className="answer-grid">
                  {question.options.map((option, index) => (
                    <button
                      key={option.id}
                      className={`answer-btn ${selected === option.id ? 'selected' : ''}`}
                      onClick={() => setSelected(option.id)}
                      disabled={submitting}
                    >
                      <span className="letter">{LETTERS[index]}</span>
                      {option.text}
                    </button>
                  ))}
                </div>
                <Button
                  size="lg"
                  loading={submitting}
                  disabled={selected === null}
                  onClick={() => submitAnswer(selected)}
                  style={{ marginTop: 20, width: '100%' }}
                >
                  Submit answer <ArrowRight size={17} />
                </Button>
                {selected === null && <p className="center" style={{ color: '#aeb5db', fontSize: 11.5, marginTop: 10 }}>Select one answer to continue.</p>}
              </>
            )}
          </div>
        )}

        {(phase === 'result' || state.result) && state.result && (
          <div className="glass-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
              <div>
                <div className="eyebrow" style={{ color: 'var(--player-text)' }}>
                  {competitive
                    ? `Round ${state.result.roundNumber || 1} · Question ${state.result.questionNumberInRound || 1} results`
                    : `Question ${state.result.questionNumber} results`}
                </div>
                <h1 style={{ fontSize: 22, margin: '4px 0' }}>{state.result.questionText}</h1>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {competitive && <Badge tone="violet">Round {state.result.roundNumber || 1}</Badge>}
                {state.result.roundComplete && state.result.personalized !== true && (
                  <Badge tone="warning">{advancementText(state.quiz, (state.result.roundNumber || 1) - 1)}</Badge>
                )}
                <Badge tone={state.result.special ? 'special' : 'neutral'}>
                  {state.result.special ? <><Sparkles size={11} /> BONUS · {state.result.bonusMultiplier || 2}X</> : 'NORMAL QUESTION'}
                </Badge>
                {state.result.personalized && <Badge tone="info">Only you can see this result</Badge>}
              </div>
            </div>
            {state.result.questionImage && <img src={state.result.questionImage} alt="Question" style={{ maxWidth: 300, borderRadius: 12, margin: '12px 0' }} />}

            {myEntry && (
              <>
                <div className={`result-status ${myEntry.status === 'correct' ? 'result-correct' : myEntry.status === 'incorrect' ? 'result-wrong' : 'result-unanswered'}`}>
                  {myEntry.status === 'correct' ? <><CheckCircle2 size={17} style={{ verticalAlign: '-4px' }} /> Correct!</>
                    : myEntry.status === 'incorrect' ? <><XCircle size={17} style={{ verticalAlign: '-4px' }} /> Incorrect</>
                      : <><Clock3 size={17} style={{ verticalAlign: '-4px' }} /> Unanswered</>}
                </div>
                <div className="breakdown">
                  <div className="breakdown-item"><span>Correct answer</span><strong style={{ fontSize: 13 }}>{state.result.correctAnswer}</strong></div>
                  <div className="breakdown-item"><span>Your answer</span><strong style={{ fontSize: 13 }}>{myEntry.submittedAnswer || '—'}</strong></div>
                  <div className="breakdown-item"><span>Position</span><strong>{myEntry.answerOrder ? `#${myEntry.answerOrder}` : '—'}</strong></div>
                  <div className="breakdown-item"><span>Base points</span><strong>{myEntry.basePoints}</strong></div>
                  <div className="breakdown-item"><span>Multiplier</span><strong>{myEntry.multiplierPercent}%{myEntry.specialMultiplier > 1 && ` ×${myEntry.specialMultiplier}`}</strong></div>
                  {myEntry.penaltyPoints > 0 && (
                    <>
                      <div className="breakdown-item"><span>Proctoring penalty</span><strong style={{ color: '#fca5a5' }}>−{myEntry.penaltyPoints}</strong></div>
                      <div className="breakdown-item"><span>Points before penalty</span><strong>{myEntry.grossPoints}</strong></div>
                    </>
                  )}
                  <div className="breakdown-item"><span>Points earned{myEntry.penaltyPoints > 0 ? ' (after penalty)' : ''}</span><strong style={{ color: '#86efac' }}>+{myEntry.earnedPoints}</strong></div>
                  <div className="breakdown-item"><span>Total score</span><strong>{myEntry.totalScore}</strong></div>
                  {competitive && (
                    <>
                      <div className="breakdown-item"><span>This round's score</span><strong>{myEntry.roundScore}</strong></div>
                      <div className="breakdown-item"><span>Round history</span><strong>{roundScoreText(state.participant?.roundScores)}</strong></div>
                    </>
                  )}
                </div>
              </>
            )}

            {!state.result.personalized && (
              <>
                <h3 style={{ color: '#fff', margin: '20px 0 6px' }}>Question leaderboard</h3>
                <div className="data-table-wrap">
                  <table className="result-table">
                    <thead>
                      <tr>
                        <th>Rank</th><th>Participant</th><th>ID</th><th>Status</th><th>Position</th>
                        {competitive && <th>Round pts</th>}
                        <th>Points</th>
                      </tr>
                    </thead>
                    <tbody>
                      {state.result.entries.map((entry) => (
                        <tr key={entry.participantId} className={entry.participantId === state.participant?.participantId ? 'me' : ''}>
                          <td>#{entry.rank}</td>
                          <td>{entry.name}</td>
                          <td className="mono">{entry.participantId}</td>
                          <td>{entry.status}</td>
                          <td>{entry.answerOrder ? `#${entry.answerOrder}` : '—'}</td>
                          {competitive && <td>{entry.roundScore}</td>}
                          <td><strong>{entry.earnedPoints}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}

            <div className="center" style={{ marginTop: 24 }}>
              <div className="waiting-spinner" style={{ width: 36, height: 36, marginBottom: 10 }} />
              <p style={{ color: 'var(--player-text)', fontSize: 13, margin: 0 }}>
                {state.result.personalized
                  ? 'Waiting for the organizer to reveal to everyone or move on…'
                  : competitive && state.result.roundComplete
                    ? `Round complete. ${advancementText(state.quiz, (state.result.roundNumber || 1) - 1)} Waiting for the organizer to start the next round…`
                    : state.quiz.autoProgression && timing.nextDueAt
                      ? `Next question in ${Math.ceil(Math.max(0, timing.nextDueAt - serverNow) / 1000)}s…`
                      : 'Waiting for the organizer to start the next question…'}
              </p>
            </div>
          </div>
        )}

        {phase === 'ended' && state.final && (
          <div className="glass-card center">
            <Trophy size={46} color="#fbbf24" />
            <div className="eyebrow" style={{ color: 'var(--player-text)', marginTop: 10 }}>Competition complete</div>
            <h1>Final results are in!</h1>
            {competitive && state.final.winner && (
              <p className="sub" style={{ color: '#fde68a' }}>
                🏆 <strong style={{ color: '#fff' }}>{state.final.winner.name}</strong> won the tournament after {state.final.roundsPlayed} round{state.final.roundsPlayed === 1 ? '' : 's'}.
              </p>
            )}
            {competitive && finalMe && (
              <>
                <p className="sub">
                  Your outcome: <strong style={{ color: '#fff' }}>{finalMe.outcome}</strong> · reached round {finalMe.roundReached || 1} · {finalMe.totalScore} total points
                </p>
                <p className="sub">Your round scores: <strong style={{ color: '#fff' }}>{roundScoreText(finalMe.roundScores)}</strong></p>
              </>
            )}
            {!competitive && (
              <p className="sub">Your final score: <strong style={{ color: '#fff' }}>{finalMe?.totalScore ?? 0}</strong> points</p>
            )}
            <div className="breakdown" style={{ maxWidth: 620, margin: '20px auto' }}>
              {state.final.podium.map((winner) => (
                <div className="breakdown-item" key={winner.participantId}>
                  <span>#{winner.rank} {winner.name}{competitive && ` · R${winner.roundReached || 1}`}</span><strong>{winner.totalScore} pts</strong>
                </div>
              ))}
            </div>
            <Button size="lg" onClick={() => navigate(`/results/${state.quiz.id}`)}>View full leaderboard <ArrowRight size={17} /></Button>
          </div>
        )}

        {phase === 'question' && !question && (
          <div className="glass-card waiting-box"><div className="waiting-spinner" /><h2>Preparing question…</h2></div>
        )}

        <p className="center" style={{ color: '#7f87b0', fontSize: 11, marginTop: 24 }}>
          <Radio size={12} style={{ verticalAlign: '-2px' }} /> Your progress and answers are stored securely on the server. Refreshing will not reset your score or the timer.
        </p>
      </div>
    </div>
  )
}

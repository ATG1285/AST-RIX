import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Ticket, ArrowRight, Zap as Bolt, Trophy, Timer, ShieldCheck, ShieldAlert } from 'lucide-react'
import { api, participantTokenKey } from '../api.js'
import { applyPlayerTheme } from '../theme.js'
import { unlockAudio } from '../audio.js'
import { PlayerIcon } from '../components/AppIcon.jsx'
import { Button, Badge } from '../components/UI.jsx'

export default function Join() {
  const { code: paramCode } = useParams()
  const [searchParams] = useSearchParams()
  const routeCode = (paramCode || searchParams.get('code') || '').toUpperCase()
  const navigate = useNavigate()
  const [code, setCode] = useState(routeCode || '')
  const [name, setName] = useState('')
  const [quiz, setQuiz] = useState(null)
  const [registration, setRegistration] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const competitive = quiz?.mode === 'competitive'

  const loadQuiz = (value) => {
    setQuiz(value)
    if (value?.theme) applyPlayerTheme(value.theme)
  }

  useEffect(() => {
    if (!routeCode) return
    api(`/quizzes/by-code/${routeCode}`)
      .then(loadQuiz)
      .catch(() => {})
  }, [routeCode])

  const lookup = async () => {
    if (!code.trim()) { setError('Enter the quiz code first.'); return }
    setError('')
    try {
      loadQuiz(await api(`/quizzes/by-code/${code.trim()}`))
    } catch (err) {
      setQuiz(null)
      setError(err.message)
    }
  }

  const register = async (event) => {
    event.preventDefault()
    unlockAudio()
    setError('')
    if (!code.trim()) { setError('Please enter a quiz code.'); return }
    if (!name.trim()) { setError('Please enter your name.'); return }
    setLoading(true)
    try {
      const result = await api('/participants/register', {
        method: 'POST',
        body: { code: code.trim(), name },
      })
      localStorage.setItem(participantTokenKey(result.participant.quizId), result.token)
      setRegistration(result)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="public-shell">
      <div className="public-top">
        <PlayerIcon size={30} />
        <div><div className="brand-name">AST RIX</div><div className="brand-sub">PLAYER APP</div></div>
      </div>

      <div className="public-wrap">
        <div className="glass-card">
          {!registration ? (
            <div className="join-grid">
              <div className="join-info">
                <div className="eyebrow" style={{ color: 'var(--player-text)' }}>Participant entry</div>
                <h1>Ready to compete?</h1>
                <p className="sub">Enter the quiz code shared by your organizer, then tell us your name. We'll generate your competitor ID automatically.</p>
                <div style={{ marginTop: 24 }}>
                  <div className="join-feature"><span><Ticket size={15} /></span> Join with a 6-character access code</div>
                  <div className="join-feature"><span><Bolt size={15} /></span> Speed-based scoring — faster correct answers earn more</div>
                  <div className="join-feature"><span><Trophy size={15} /></span> Bonus questions are marked by the organizer</div>
                  <div className="join-feature"><span><ShieldCheck size={15} /></span> Only your name is required — no email or phone</div>
                </div>
              </div>

              <form onSubmit={register}>
                {error && <div className="public-error">{error}</div>}
                <div className="field" style={{ marginBottom: 14 }}>
                  <span className="glass-label">QUIZ CODE</span>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="glass-input"
                      value={code}
                      onChange={(e) => setCode(e.target.value.toUpperCase())}
                      onBlur={lookup}
                      placeholder="e.g. A3F9KQ"
                      maxLength={6}
                      style={{ textTransform: 'uppercase', letterSpacing: '0.18em', fontWeight: 700 }}
                    />
                    <Button type="button" variant="soft" onClick={lookup}>Find</Button>
                  </div>
                </div>

                {quiz && (
                  <div className="quiz-brief">
                    <div className="quiz-brief-title"><Trophy size={15} /><strong>{quiz.title}</strong></div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                      <Badge tone={competitive ? 'violet' : 'neutral'}>{competitive ? 'Competitive tournament' : 'Casual quiz'}</Badge>
                      <Badge tone={quiz.antiCheatEnabled ? 'danger' : 'success'}>
                        {quiz.antiCheatEnabled ? <><ShieldAlert size={11} /> Punishment on</> : <><ShieldCheck size={11} /> Punishment off</>}
                      </Badge>
                    </div>
                    <div className="quiz-brief-meta">
                      {competitive
                        ? `Up to ${quiz.roundCount || 4} rounds · ${quiz.questionsPerRound} fresh questions per round`
                        : `${quiz.questionCount} questions`} · {quiz.participantCount} already joined · {quiz.settings?.timerEnabled ? `${quiz.settings.questionDuration}s per question` : 'untimed'}
                    </div>
                    {quiz.description && <p className="quiz-brief-text">{quiz.description}</p>}
                    {quiz.instructions && (
                      <>
                        <div className="quiz-brief-label">Organizer instructions</div>
                        <p className="quiz-brief-text">{quiz.instructions}</p>
                      </>
                    )}
                    {competitive ? (
                      <>
                        <div className="quiz-brief-label">Tournament ladder</div>
                        <p className="quiz-brief-text">
                          Only this round's score decides who advances. More than 40 players: top 10% → top 4 → top 2 → winner. 40 or fewer: top 4 → top 2 → winner in round 3. Punishment is always on.
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="quiz-brief-label">Bonus questions</div>
                        <div className="chip-row">
                          {quiz.bonusQuestions?.length
                            ? quiz.bonusQuestions.map((position) => <Badge key={position} tone="special">Q{position} · BONUS</Badge>)
                            : <span className="quiz-brief-text">None in this quiz</span>}
                        </div>
                      </>
                    )}
                    <p className="quiz-brief-text" style={{ marginTop: 10 }}>
                      {quiz.antiCheatEnabled
                        ? 'Leaving the quiz during a live question forfeits all points for that question and bars you from the next one.'
                        : 'Punishment is off for this casual quiz — leaving the quiz has no penalty or violation log.'}
                    </p>
                  </div>
                )}

                <div className="field" style={{ marginBottom: 18 }}>
                  <span className="glass-label">PARTICIPANT NAME</span>
                  <input
                    className="glass-input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Enter your name"
                    maxLength={60}
                    autoComplete="name"
                  />
                  <span style={{ fontSize: 11, color: '#9ea5ce', marginTop: 5 }}>Names must be unique within each quiz.</span>
                </div>

                <Button type="submit" size="lg" loading={loading} style={{ width: '100%' }}>
                  Register & get my ID <ArrowRight size={17} />
                </Button>
              </form>
            </div>
          ) : (
            <div className="center" style={{ maxWidth: 560, margin: '0 auto' }}>
              <div style={{ fontSize: 40 }}>🎉</div>
              <div className="eyebrow" style={{ color: 'var(--player-text)' }}>Registration complete</div>
              <h1>Welcome, {registration.participant.name}!</h1>
              <p className="sub">You're registered for <strong style={{ color: '#fff' }}>{registration.quizTitle}</strong>. Your competitor ID is shown below — keep it for the whole competition.</p>
              <div className="id-reveal">
                <div className="small">Your generated participant ID</div>
                <div className="big-id">{registration.participant.participantId}</div>
                <div className="small">Saved automatically · never reused</div>
              </div>
              <Button size="lg" onClick={() => navigate(`/play/${registration.token}`)} style={{ width: '100%' }}>
                Start Quiz <ArrowRight size={17} />
              </Button>
              <p style={{ color: '#9ea5ce', fontSize: 11.5, marginTop: 14 }}>
                <Timer size={12} style={{ verticalAlign: '-2px' }} /> Wait for the organizer to start the quiz. Your timer begins when everyone is ready.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

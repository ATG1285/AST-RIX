import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import {
  ArrowUp, ArrowDown, Trash2, Plus, Eye, Sparkles, Save, Send,
  CheckCircle2, AlertCircle, X, Music2, Volume2, Palette, Trophy, ShieldAlert,
} from 'lucide-react'
import { api, getOwnerKey, rememberOwner } from '../api.js'
import { THEME_PRESETS, FONT_PRESETS, normalizeTheme } from '../theme.js'
import {
  Button, Card, Badge, Field, Alert, Modal, PageHeader, Spinner,
} from '../components/UI.jsx'

const MODE_CASUAL = 'casual'
const MODE_COMPETITIVE = 'competitive'
const DEFAULT_QUESTION_COUNT = 20
const MIN_QUESTION_COUNT = 3
const MAX_QUESTION_COUNT = 50
const COMPETITIVE_ROUNDS = 4
const MAX_COMPETITIVE_PER_ROUND = Math.floor(MAX_QUESTION_COUNT / COMPETITIVE_ROUNDS)
const QUICK_COUNTS_CASUAL = [3, 5, 10, 15, 20]
const QUICK_COUNTS_COMPETITIVE = [3, 4, 5, 6, 8, 10, 12]

function roundCountForMode(mode) {
  return mode === MODE_COMPETITIVE ? COMPETITIVE_ROUNDS : 1
}

function clampCount(value, mode, fallback) {
  const max = mode === MODE_COMPETITIVE ? MAX_COMPETITIVE_PER_ROUND : MAX_QUESTION_COUNT
  return Math.min(max, Math.max(MIN_QUESTION_COUNT, Number(value) || fallback))
}

function ladderSummary(mode, players = 0) {
  if (mode !== MODE_COMPETITIVE) return 'One round — winner ranked by total points.'
  if (players > 40) {
    const first = Math.max(1, Math.ceil(players * 0.1))
    return `Round 1: top ${first} (10%) → top 4 → top 2 → final winner.`
  }
  return 'Top 4 → top 2 → final winner. The final is round 3.'
}

function resizeQuestions(questions, count, make) {
  const next = [...questions]
  while (next.length < count) next.push(make())
  if (next.length > count) next.length = count
  return next
}

function blankQuestion(basePoints, bonusMultiplier = 2) {
  return {
    text: '',
    image: '',
    basePoints,
    timeLimit: null,
    bonus: false,
    bonusMultiplier,
    correctIndex: 0,
    options: [{ text: '' }, { text: '' }],
  }
}

const LETTERS = ['A', 'B', 'C', 'D']
const AI_PRESETS_KEY = 'ast-rix:ai-presets'
const AI_PRESETS = [
  {
    id: 'groq',
    name: 'Groq free API',
    apiKey: '',
    model: 'openai/gpt-oss-20b',
    baseUrl: 'https://api.groq.com/openai/v1',
  },
  {
    id: 'normal',
    name: 'Normal (OpenAI default)',
    apiKey: '',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
  },
]

function readAiPresets() {
  try {
    const saved = JSON.parse(localStorage.getItem(AI_PRESETS_KEY) || 'null')
    if (Array.isArray(saved) && saved.length) return saved
  } catch {
    /* fall back to the built-in presets */
  }
  localStorage.setItem(AI_PRESETS_KEY, JSON.stringify(AI_PRESETS))
  return AI_PRESETS
}

function writeAiPresets(presets) {
  localStorage.setItem(AI_PRESETS_KEY, JSON.stringify(presets))
}

function initialAiState() {
  const presets = readAiPresets()
  const prefs = readAiPrefs()
  const presetId = prefs.presetId
    || (prefs.apiKey === undefined
      ? 'groq'
      : String(prefs.baseUrl || '').includes('groq') ? 'groq' : 'normal')
  const preset = presets.find((item) => item.id === presetId) || presets[0]
  return {
    presets,
    presetId: preset?.id || presetId,
    apiKey: prefs.apiKey ?? preset?.apiKey ?? '',
    model: prefs.model || preset?.model || 'gpt-4o-mini',
    baseUrl: prefs.baseUrl || preset?.baseUrl || 'https://api.openai.com/v1',
    remember: prefs.apiKey !== undefined ? Boolean(prefs.apiKey) : presetId === 'groq',
  }
}

function readAiPrefs() {
  try {
    return JSON.parse(localStorage.getItem('ast-rix:ai') || '{}')
  } catch {
    return {}
  }
}

function defaultTheme() {
  return { ...normalizeTheme(THEME_PRESETS[0]) }
}

export default function QuizEditor() {
  const { id } = useParams()
  const navigate = useNavigate()
  const isEdit = Boolean(id)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState(null)
  const [preview, setPreview] = useState(null)
  const [fullPreview, setFullPreview] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiTopic, setAiTopic] = useState('')
  const [aiCount, setAiCount] = useState(DEFAULT_QUESTION_COUNT)
  const [aiDifficulty, setAiDifficulty] = useState('medium')
  const initialAi = useMemo(() => initialAiState(), [])
  const [aiPresets, setAiPresets] = useState(initialAi.presets)
  const [aiPresetId, setAiPresetId] = useState(initialAi.presetId)
  const [aiKey, setAiKey] = useState(initialAi.apiKey)
  const [aiModel, setAiModel] = useState(initialAi.model)
  const [aiBaseUrl, setAiBaseUrl] = useState(initialAi.baseUrl)
  const [aiRemember, setAiRemember] = useState(initialAi.remember)
  const [quiz, setQuiz] = useState({
    title: '',
    description: '',
    category: 'General',
    coverImage: '',
    instructions: '',
    mode: MODE_CASUAL,
    roundCount: 1,
    questionsPerRound: DEFAULT_QUESTION_COUNT,
    questionCount: DEFAULT_QUESTION_COUNT,
    antiCheatEnabled: true,
    theme: defaultTheme(),
    audio: { soundEnabled: true, musicEnabled: true },
    settings: {
      timerEnabled: true,
      totalQuizDuration: 1800,
      questionDuration: 30,
      autoProgression: false,
      resultDisplayDuration: 12,
    },
    questions: Array.from({ length: DEFAULT_QUESTION_COUNT }, () => blankQuestion(100)),
  })

  const makeQuestion = () => blankQuestion(
    Number(settings?.default_base_points) || 100,
    Number(settings?.default_bonus_multiplier) || 2,
  )

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        const systemSettings = await api('/settings')
        if (!active) return
        setSettings(systemSettings)
        let loaded = null
        if (isEdit) {
          loaded = await api(`/quizzes/${id}`, { ownerId: id })
        }
        if (!active) return
        const basePoints = Number(systemSettings.default_base_points) || 100
        const bonusMultiplier = Number(systemSettings.default_bonus_multiplier) || 2
        const defaultCount = clampCount(systemSettings.default_question_count, MODE_CASUAL, DEFAULT_QUESTION_COUNT)
        if (loaded) {
          const mode = loaded.mode === MODE_COMPETITIVE ? MODE_COMPETITIVE : MODE_CASUAL
          const roundCount = roundCountForMode(mode)
          const perRound = clampCount(
            loaded.questionsPerRound ?? loaded.configuredQuestionCount ?? defaultCount,
            mode,
            defaultCount,
          )
          const total = perRound * roundCount
          setQuiz({
            title: loaded.title,
            description: loaded.description,
            category: loaded.category,
            coverImage: loaded.coverImage,
            instructions: loaded.instructions,
            mode,
            roundCount,
            questionsPerRound: perRound,
            questionCount: total,
            antiCheatEnabled: mode === MODE_COMPETITIVE || loaded.antiCheatEnabled !== false,
            theme: normalizeTheme(loaded.theme || {}),
            audio: {
              soundEnabled: loaded.audio?.soundEnabled !== false,
              musicEnabled: loaded.audio?.musicEnabled !== false,
            },
            settings: loaded.settings,
            questions: loaded.questions.length
              ? resizeQuestions(loaded.questions, total, () => blankQuestion(basePoints, bonusMultiplier))
              : Array.from({ length: total }, () => blankQuestion(basePoints, bonusMultiplier)),
          })
          setAiCount(perRound)
        } else {
          setQuiz((current) => ({
            ...current,
            questionsPerRound: defaultCount,
            questionCount: defaultCount,
            settings: {
              timerEnabled: systemSettings.timer_enabled !== 'false',
              totalQuizDuration: Number(systemSettings.default_question_duration) * defaultCount || 1800,
              questionDuration: Number(systemSettings.default_question_duration) || 30,
              autoProgression: systemSettings.auto_progression === 'true',
              resultDisplayDuration: Number(systemSettings.default_result_display) || 12,
            },
            questions: Array.from({ length: defaultCount }, () => blankQuestion(basePoints, bonusMultiplier)),
          }))
        }
      } catch (err) {
        if (active) setError(err.message)
      } finally {
        if (active) setLoading(false)
      }
    }
    load()
    return () => { active = false }
  }, [id, isEdit])

  const competitive = quiz.mode === MODE_COMPETITIVE
  const quickCounts = competitive ? QUICK_COUNTS_COMPETITIVE : QUICK_COUNTS_CASUAL

  const issues = useMemo(() => {
    const problems = []
    if (!quiz.title.trim()) problems.push('Quiz title is required.')
    quiz.questions.forEach((question, index) => {
      const number = index + 1
      if (!question.text.trim()) problems.push(`Question ${number}: question text is required.`)
      const filled = question.options.filter((option) => option.text.trim())
      if (filled.length < 2) problems.push(`Question ${number}: add at least 2 answer options.`)
      if (question.correctIndex < 0 || question.correctIndex >= question.options.length || !question.options[question.correctIndex]?.text.trim()) {
        problems.push(`Question ${number}: select a valid correct answer.`)
      }
      if (!question.basePoints || question.basePoints < 1) problems.push(`Question ${number}: base points must be at least 1.`)
    })
    if (quiz.questions.length !== quiz.questionCount) {
      problems.push(`Exactly ${quiz.questionCount} questions are required${competitive ? ` (${quiz.questionsPerRound} per round × ${quiz.roundCount} rounds)` : ''}.`)
    }
    return problems
  }, [quiz, competitive])

  const configured = useMemo(() => {
    const invalid = new Set()
    for (const issue of issues) {
      const match = issue.match(/^Question (\d+):/)
      if (match) invalid.add(Number(match[1]))
    }
    return Math.min(quiz.questionCount, quiz.questions.filter((_, index) => !invalid.has(index + 1)).length)
  }, [issues, quiz.questionCount, quiz.questions])
  const canPublish = issues.length === 0

  const setTop = (patch) => setQuiz((current) => ({ ...current, ...patch }))
  const setSetting = (key, value) => setQuiz((current) => ({
    ...current, settings: { ...current.settings, [key]: value },
  }))
  const setTheme = (patch) => setQuiz((current) => ({ ...current, theme: { ...current.theme, ...patch } }))
  const setAudio = (patch) => setQuiz((current) => ({ ...current, audio: { ...current.audio, ...patch } }))

  const setMode = (mode) => {
    setQuiz((current) => {
      if (current.mode === mode) return current
      const roundCount = roundCountForMode(mode)
      const perRound = clampCount(current.questionsPerRound, mode, current.questionsPerRound)
      const total = perRound * roundCount
      return {
        ...current,
        mode,
        roundCount,
        questionsPerRound: perRound,
        questionCount: total,
        antiCheatEnabled: mode === MODE_COMPETITIVE ? true : current.antiCheatEnabled,
        questions: resizeQuestions(current.questions, total, makeQuestion),
      }
    })
    setAiCount((value) => clampCount(value, mode, mode === MODE_COMPETITIVE ? 10 : DEFAULT_QUESTION_COUNT))
  }

  const setQuestionsPerRound = (value) => {
    setQuiz((current) => {
      const perRound = clampCount(value, current.mode, current.questionsPerRound)
      const total = perRound * current.roundCount
      return {
        ...current,
        questionsPerRound: perRound,
        questionCount: total,
        questions: resizeQuestions(current.questions, total, makeQuestion),
      }
    })
  }

  const patchQuestion = (index, patch) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, i) => (i === index ? { ...question, ...patch } : question)),
  }))

  const patchOption = (questionIndex, optionIndex, text) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, i) => {
      if (i !== questionIndex) return question
      return { ...question, options: question.options.map((option, oi) => (oi === optionIndex ? { text } : option)) }
    }),
  }))

  const addOption = (questionIndex) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, i) =>
      i === questionIndex && question.options.length < 4
        ? { ...question, options: [...question.options, { text: '' }] }
        : question),
  }))

  const removeOption = (questionIndex, optionIndex) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, i) => {
      if (i !== questionIndex || question.options.length <= 2) return question
      const options = question.options.filter((_, oi) => oi !== optionIndex)
      let correctIndex = question.correctIndex
      if (correctIndex === optionIndex) correctIndex = 0
      else if (correctIndex > optionIndex) correctIndex -= 1
      return { ...question, options, correctIndex }
    }),
  }))

  const moveQuestion = (index, direction) => setQuiz((current) => {
    const target = index + direction
    if (target < 0 || target >= current.questions.length) return current
    const questions = [...current.questions]
    const [moved] = questions.splice(index, 1)
    questions.splice(target, 0, moved)
    return { ...current, questions }
  })

  const deleteQuestion = (index) => setQuiz((current) => ({
    ...current,
    questions: current.questions.filter((_, i) => i !== index),
  }))

  const addQuestion = () => setQuiz((current) => current.questions.length >= current.questionCount
    ? current
    : { ...current, questions: [...current.questions, makeQuestion()] })

  const save = async (publish) => {
    setSaving(true)
    setError('')
    try {
      // The server reads questionsPerRound/mode and validates the exact total.
      const body = {
        ...quiz,
        questionCount: quiz.questions.length,
        questionsPerRound: quiz.questionsPerRound,
        roundCount: quiz.roundCount,
        mode: quiz.mode,
        antiCheatEnabled: competitive ? true : quiz.antiCheatEnabled,
        publish,
      }
      const saved = isEdit
        ? await api(`/quizzes/${id}`, { method: 'PUT', ownerId: id, body })
        : await api('/quizzes', { method: 'POST', body })
      if (!isEdit) rememberOwner(saved.id, saved.ownerKey)
      navigate(publish ? `/host/${saved.id}` : '/quizzes')
    } catch (err) {
      setError(err.message)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } finally {
      setSaving(false)
    }
  }

  const applyAiPreset = (id) => {
    const preset = aiPresets.find((item) => item.id === id)
    if (!preset) return
    setAiPresetId(id)
    setAiKey(preset.apiKey)
    setAiModel(preset.model)
    setAiBaseUrl(preset.baseUrl)
  }

  const generateAiQuiz = async () => {
    if (!aiTopic.trim()) {
      setError('Enter a topic for the AI quiz.')
      return
    }
    if (!aiKey.trim()) {
      setError('Enter an API key. It is sent only to this Creator PC and is not stored on the server.')
      return
    }
    setAiBusy(true)
    setError('')
    try {
      const perRound = clampCount(aiCount, quiz.mode, quiz.questionsPerRound)
      const draft = await api('/ai/generate', {
        method: 'POST',
        body: {
          topic: aiTopic,
          mode: quiz.mode,
          questionsPerRound: perRound,
          questionCount: competitive ? perRound * COMPETITIVE_ROUNDS : perRound,
          difficulty: aiDifficulty,
          apiKey: aiKey,
          model: aiModel,
          baseUrl: aiBaseUrl,
        },
      })
      if (aiRemember) {
        const nextPresets = aiPresets.map((item) => item.id === aiPresetId
          ? { ...item, apiKey: aiKey, model: aiModel, baseUrl: aiBaseUrl }
          : item)
        setAiPresets(nextPresets)
        writeAiPresets(nextPresets)
        localStorage.setItem('ast-rix:ai', JSON.stringify({
          apiKey: aiKey, model: aiModel, baseUrl: aiBaseUrl, presetId: aiPresetId,
        }))
      } else {
        localStorage.removeItem('ast-rix:ai')
      }
      const draftMode = draft.mode === MODE_COMPETITIVE ? MODE_COMPETITIVE : MODE_CASUAL
      const draftRounds = roundCountForMode(draftMode)
      const draftPerRound = clampCount(draft.questionsPerRound ?? Math.ceil(draft.questions.length / draftRounds), draftMode, perRound)
      setQuiz((current) => ({
        ...current,
        title: draft.title || current.title,
        description: draft.description || current.description,
        category: draft.category || current.category,
        mode: draftMode,
        roundCount: draftRounds,
        questionsPerRound: draftPerRound,
        questionCount: draftMode === MODE_COMPETITIVE ? draftPerRound * draftRounds : draft.questions.length,
        antiCheatEnabled: draftMode === MODE_COMPETITIVE ? true : current.antiCheatEnabled,
        questions: draft.questions.map((question) => ({ ...question, image: question.image || '' })),
        settings: {
          ...current.settings,
          totalQuizDuration: Math.max(60, draft.questions.length * (Number(current.settings.questionDuration) || 30)),
        },
      }))
      setAiCount(draftPerRound)
      setAiOpen(false)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (err) {
      setError(err.message)
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } finally {
      setAiBusy(false)
    }
  }

  if (loading) return <Spinner label="Loading quiz editor…" />

  return (
    <>
      <PageHeader
        eyebrow={isEdit ? 'Edit quiz' : 'Quiz builder'}
        title={isEdit ? 'Edit your quiz' : 'Create a new quiz'}
        subtitle={competitive
          ? `Competitive tournament · ${quiz.questionsPerRound} fresh questions per round × ${COMPETITIVE_ROUNDS} rounds · ${quiz.questionCount} total questions.`
          : `Casual quiz · choose ${MIN_QUESTION_COUNT}–${MAX_QUESTION_COUNT} questions and mark any question as a bonus.`}
        actions={
          <>
            <Button variant="soft" onClick={() => setAiOpen(true)}><Sparkles size={16} /> AI from topic</Button>
            <Button variant="ghost" onClick={() => setFullPreview(true)}><Eye size={16} /> Preview all</Button>
            <Button variant="ghost" onClick={() => save(false)} loading={saving} disabled={isEdit && !getOwnerKey(id)}><Save size={16} /> Save draft</Button>
            <Button onClick={() => save(true)} loading={saving} disabled={!canPublish || saving}>
              <Send size={16} /> Publish & host
            </Button>
          </>
        }
      />

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="editor-layout">
        <div>
          <Card className="form-card">
            <h2 style={{ marginBottom: 16 }}>Basic information</h2>
            <div className="form-grid">
              <Field label="Quiz title" required>
                <input value={quiz.title} maxLength={160} onChange={(e) => setTop({ title: e.target.value })} placeholder="e.g. General Knowledge Championship" />
              </Field>
              <Field label="Category">
                <input value={quiz.category} onChange={(e) => setTop({ category: e.target.value })} placeholder="General Knowledge" />
              </Field>
              <Field label="Description" className="full">
                <textarea value={quiz.description} onChange={(e) => setTop({ description: e.target.value })} placeholder="Tell participants what this quiz is about…" />
              </Field>
              <Field label="Instructions (shown to players before the quiz)" className="full">
                <textarea value={quiz.instructions} onChange={(e) => setTop({ instructions: e.target.value })} placeholder="Answer quickly — speed decides your points! Question 3 is a bonus." />
              </Field>
              <Field label="Cover image URL (optional)" className="full" hint="Paste a link to an image. Leave blank for the default gradient cover.">
                <input value={quiz.coverImage} onChange={(e) => setTop({ coverImage: e.target.value })} placeholder="https://…" />
              </Field>
            </div>
            <div className="alert alert-info" style={{ marginTop: 16, marginBottom: 0 }}>
              <Sparkles size={17} />
              <div>A unique quiz access code is generated automatically when you save. Share it with participants so they can join.</div>
            </div>
          </Card>

          <Card className="form-card" style={{ marginTop: 16 }}>
            <div className="section-head"><h2><Trophy size={18} style={{ verticalAlign: '-3px', marginRight: 6 }} />Competition mode</h2></div>
            <div className="mode-grid">
              <button
                type="button"
                className={`mode-choice ${!competitive ? 'active' : ''}`}
                onClick={() => setMode(MODE_CASUAL)}
              >
                <span className="mode-choice-title">Casual / Normal</span>
                <strong>One round</strong>
                <span>Quiz ends after the questions are played. Punishment can be turned off.</span>
              </button>
              <button
                type="button"
                className={`mode-choice ${competitive ? 'active' : ''}`}
                onClick={() => setMode(MODE_COMPETITIVE)}
              >
                <span className="mode-choice-title">Competitive / Tournament</span>
                <strong>Fresh questions every round</strong>
                <span>Up to 4 rounds. Punishment is always on and ranking uses this round only.</span>
              </button>
            </div>
            <div className="form-grid" style={{ marginTop: 16 }}>
              <Field
                label={competitive ? 'Questions per round' : 'Number of questions'}
                className="full"
                hint={competitive
                  ? `${COMPETITIVE_ROUNDS} fresh rounds × ${quiz.questionsPerRound} questions = ${quiz.questionCount} total questions (max ${MAX_COMPETITIVE_PER_ROUND} per round).`
                  : `Quick pick: ${QUICK_COUNTS_CASUAL.join(', ')} · custom: ${MIN_QUESTION_COUNT}–${MAX_QUESTION_COUNT}`}
              >
                <div className="count-picker">
                  {quickCounts.map((count) => (
                    <button
                      type="button"
                      key={count}
                      className={`count-chip ${quiz.questionsPerRound === count ? 'active' : ''}`}
                      onClick={() => setQuestionsPerRound(count)}
                    >
                      {competitive ? `${count} / round` : `${count} questions`}
                    </button>
                  ))}
                  <input
                    type="number"
                    min={MIN_QUESTION_COUNT}
                    max={competitive ? MAX_COMPETITIVE_PER_ROUND : MAX_QUESTION_COUNT}
                    value={quiz.questionsPerRound}
                    onChange={(e) => setQuestionsPerRound(e.target.value)}
                    aria-label={competitive ? 'Custom questions per round' : 'Custom number of questions'}
                    style={{ width: competitive ? 130 : 92 }}
                  />
                </div>
              </Field>
              <Field label="Cheating punishment" className="full">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={competitive || quiz.antiCheatEnabled}
                    disabled={competitive}
                    onChange={(e) => setTop({ antiCheatEnabled: e.target.checked })}
                  />
                  <ShieldAlert size={14} /> Forfeit full question points and bar the next question
                </label>
                <div className="text-muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                  {competitive
                    ? 'Always enforced in competitive/tournament mode.'
                    : 'Turn this off for a relaxed casual quiz — no violation log, penalty, or next-question ban.'}
                </div>
              </Field>
            </div>
            <div className="alert alert-info" style={{ marginTop: 14, marginBottom: 0 }}>
              <Trophy size={17} />
              <div>
                {competitive
                  ? `Ladder: ${ladderSummary(competitive, 41)} With 40 or fewer players: ${ladderSummary(competitive, 4)}`
                  : ladderSummary(competitive)}
              </div>
            </div>
          </Card>

          <Card className="form-card" style={{ marginTop: 16 }}>
            <h2 style={{ marginBottom: 6 }}><Palette size={18} style={{ verticalAlign: '-3px', marginRight: 6 }} />Look & sound</h2>
            <p className="text-muted" style={{ fontSize: 12, marginBottom: 14 }}>These settings follow this quiz into the Player App. Choose green here and every player joining this quiz sees green.</p>
            <div className="form-grid">
              <Field label="Theme preset" className="full">
                <div className="chip-row">
                  {THEME_PRESETS.map((preset) => (
                    <button
                      type="button"
                      key={preset.name}
                      className={`theme-chip ${quiz.theme.primary === preset.primary ? 'active' : ''}`}
                      onClick={() => setTheme({ ...preset })}
                      style={{ '--chip': preset.primary }}
                    >
                      <span className="theme-dot" /> {preset.name}
                    </button>
                  ))}
                </div>
              </Field>
              <Field label="Primary color">
                <input type="color" value={quiz.theme.primary} onChange={(e) => setTheme({ primary: e.target.value })} />
              </Field>
              <Field label="Secondary color">
                <input type="color" value={quiz.theme.secondary} onChange={(e) => setTheme({ secondary: e.target.value })} />
              </Field>
              <Field label="Background color">
                <input type="color" value={quiz.theme.background} onChange={(e) => setTheme({ background: e.target.value })} />
              </Field>
              <Field label="Font style">
                <select value={quiz.theme.font} onChange={(e) => setTheme({ font: e.target.value })}>
                  {FONT_PRESETS.map((font) => <option key={font.name} value={font.name}>{font.name}</option>)}
                </select>
              </Field>
            </div>
            <div className="chip-row" style={{ marginTop: 14 }}>
              <label className="check-row"><input type="checkbox" checked={quiz.audio.musicEnabled} onChange={(e) => setAudio({ musicEnabled: e.target.checked })} /> <Music2 size={14} /> Lobby & question music</label>
              <label className="check-row"><input type="checkbox" checked={quiz.audio.soundEnabled} onChange={(e) => setAudio({ soundEnabled: e.target.checked })} /> <Volume2 size={14} /> Correct-answer sound</label>
            </div>
          </Card>

          <div className="section-head">
            <h2>Questions ({quiz.questions.length}/{quiz.questionCount})</h2>
            <Button
              variant="ghost"
              size="sm"
              onClick={addQuestion}
              disabled={quiz.questions.length >= quiz.questionCount}
            >
              <Plus size={15} /> Add question
            </Button>
          </div>

          {quiz.questions.map((question, index) => {
            const bonus = Boolean(question.bonus)
            const multiplier = Number(question.bonusMultiplier) || 2
            const roundNumber = competitive ? Math.floor(index / quiz.questionsPerRound) + 1 : 1
            const numberInRound = competitive ? index % quiz.questionsPerRound + 1 : index + 1
            return (
              <div key={index}>
                {competitive && index % quiz.questionsPerRound === 0 && (
                  <div className="round-divider">
                    <Trophy size={15} /> Round {roundNumber}
                    <span>Questions {index + 1}–{Math.min(quiz.questionCount, index + quiz.questionsPerRound)}</span>
                  </div>
                )}
                <Card className={`question-card ${bonus ? 'special' : ''}`}>
                  <div className="question-card-head">
                    <div className="q-number">{index + 1}</div>
                    <strong style={{ fontSize: 13 }}>
                      {competitive ? `Round ${roundNumber} · Question ${numberInRound}` : `Question ${index + 1}`}
                    </strong>
                    {bonus && <>
                      <Badge tone="special"><Sparkles size={11} /> Bonus question</Badge>
                      <Badge tone="warning">{multiplier}X POINTS</Badge>
                    </>}
                    <div className="q-head-actions">
                      <button className="icon-btn" title="Preview question" onClick={() => setPreview({ question, index, roundNumber, numberInRound })}><Eye size={16} /></button>
                      <button className="icon-btn" title="Move up" disabled={index === 0} onClick={() => moveQuestion(index, -1)}><ArrowUp size={16} /></button>
                      <button className="icon-btn" title="Move down" disabled={index === quiz.questions.length - 1} onClick={() => moveQuestion(index, 1)}><ArrowDown size={16} /></button>
                      <button className="icon-btn danger" title="Delete question" onClick={() => deleteQuestion(index)}><Trash2 size={16} /></button>
                    </div>
                  </div>

                  <div className="q-fields">
                    <Field label="Question text" required className="full" >
                      <textarea
                        value={question.text}
                        onChange={(e) => patchQuestion(index, { text: e.target.value })}
                        placeholder="Type your question…"
                        style={{ minHeight: 60 }}
                      />
                    </Field>
                    <Field label="Base points">
                      <input type="number" min="1" value={question.basePoints} onChange={(e) => patchQuestion(index, { basePoints: Number(e.target.value) })} />
                    </Field>
                    <Field label="Time limit (sec, optional)">
                      <input type="number" min="1" value={question.timeLimit ?? ''} onChange={(e) => patchQuestion(index, { timeLimit: e.target.value === '' ? null : Number(e.target.value) })} placeholder={String(settings?.default_question_duration || 30)} />
                    </Field>
                    <Field label="Image URL (optional)">
                      <input value={question.image} onChange={(e) => patchQuestion(index, { image: e.target.value })} placeholder="https://…" />
                    </Field>
                    <Field label="Bonus settings" className="full">
                      <div className="bonus-row">
                        <label className="check-row">
                          <input type="checkbox" checked={bonus} onChange={(e) => patchQuestion(index, { bonus: e.target.checked })} />
                          Make this a bonus question
                        </label>
                        <select
                          value={multiplier}
                          disabled={!bonus}
                          onChange={(e) => patchQuestion(index, { bonusMultiplier: Number(e.target.value) })}
                          aria-label="Bonus multiplier"
                        >
                          {[2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}X points</option>)}
                        </select>
                      </div>
                    </Field>
                  </div>

                  <div className="options-block">
                    <div className="options-label">Answer options — select the correct one</div>
                    {question.options.map((option, optionIndex) => (
                      <div className={`option-row ${question.correctIndex === optionIndex ? 'correct' : ''}`} key={optionIndex}>
                        <input
                          type="radio"
                          name={`correct-${index}`}
                          checked={question.correctIndex === optionIndex}
                          onChange={() => patchQuestion(index, { correctIndex: optionIndex })}
                          aria-label={`Mark option ${LETTERS[optionIndex]} as correct`}
                        />
                        <div className="option-letter">{LETTERS[optionIndex]}</div>
                        <input value={option.text} onChange={(e) => patchOption(index, optionIndex, e.target.value)} placeholder={`Option ${LETTERS[optionIndex]}`} />
                        {question.options.length > 2 && (
                          <button className="icon-btn danger" onClick={() => removeOption(index, optionIndex)} title="Remove option"><X size={15} /></button>
                        )}
                      </div>
                    ))}
                    {question.options.length < 4 && (
                      <Button variant="ghost" size="xs" onClick={() => addOption(index)} style={{ marginTop: 4 }}>
                        <Plus size={13} /> Add option
                      </Button>
                    )}
                  </div>
                  {bonus && <div style={{ marginTop: 12, fontSize: 11.5, fontWeight: 700, color: '#a2660a' }}>
                    First correct answer earns {question.basePoints * multiplier} points (base × {multiplier}).
                  </div>}
                </Card>
              </div>
            )
          })}

          {quiz.questions.length < quiz.questionCount && (
            <Card className="center">
              <p className="text-muted" style={{ fontSize: 13 }}>{quiz.questionCount - quiz.questions.length} question(s) missing.</p>
              <Button variant="soft" onClick={addQuestion}><Plus size={15} /> Add question</Button>
            </Card>
          )}
        </div>

        <Card className="side-panel">
          <h3>Readiness</h3>
          <div style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600 }}>
            {configured}/{quiz.questionCount} questions configured
          </div>
          <div className="progress-track"><div className="progress-fill" style={{ width: `${(configured / quiz.questionCount) * 100}%` }} /></div>
          <div className="text-muted" style={{ fontSize: 11.5, marginTop: 8 }}>
            {competitive
              ? `${quiz.roundCount} rounds · ${quiz.questionsPerRound} questions per round · ${quiz.questionCount} total`
              : '1 round · casual scoring by total points'}
          </div>
          {canPublish ? (
            <div className="alert alert-success" style={{ marginTop: 12, marginBottom: 0 }}>
              <CheckCircle2 size={17} />
              <div>All {quiz.questionCount} questions are ready. You can publish and host this quiz.</div>
            </div>
          ) : (
            <>
              <div style={{ fontSize: 12, fontWeight: 700, margin: '14px 0 8px' }}>Before publishing:</div>
              <div className="issue-list">
                {issues.map((issue, index) => <div key={index}>• {issue}</div>)}
              </div>
            </>
          )}

          <hr style={{ border: 'none', borderTop: '1px solid var(--line)', margin: '18px 0' }} />
          <h3>Timer settings</h3>
          <label className="check-row">
            <input type="checkbox" checked={quiz.settings.timerEnabled} onChange={(e) => setSetting('timerEnabled', e.target.checked)} />
            Enable question timer
          </label>
          <div className="form-grid" style={{ gap: 12 }}>
            <Field label="Question duration (sec)">
              <input type="number" min="5" value={quiz.settings.questionDuration} onChange={(e) => setSetting('questionDuration', Number(e.target.value))} />
            </Field>
            <Field label="Quiz duration (sec)">
              <input type="number" min="60" value={quiz.settings.totalQuizDuration} onChange={(e) => setSetting('totalQuizDuration', Number(e.target.value))} />
            </Field>
            <Field label="Result display (sec)">
              <input type="number" min="3" value={quiz.settings.resultDisplayDuration} onChange={(e) => setSetting('resultDisplayDuration', Number(e.target.value))} />
            </Field>
          </div>
          <label className="check-row" style={{ marginTop: 14 }}>
            <input type="checkbox" checked={quiz.settings.autoProgression} onChange={(e) => setSetting('autoProgression', e.target.checked)} />
            Automatically advance to next question
          </label>
          <div className="alert alert-warning" style={{ marginTop: 6, marginBottom: 0 }}>
            <AlertCircle size={16} />
            <div>Only questions you mark as bonus award extra points. Answers are revealed to players when everyone answers, the timer ends, or you press Reveal.</div>
          </div>
        </Card>
      </div>

      <Modal
        open={Boolean(preview)}
        onClose={() => setPreview(null)}
        title={`Preview ${competitive && preview ? `round ${preview.roundNumber}, ` : ''}question ${preview ? preview.index + 1 : ''}`}
        footer={<Button variant="ghost" onClick={() => setPreview(null)}>Close</Button>}
      >
        {preview && <>
          {preview.question.bonus && <Badge tone="special">{preview.question.bonusMultiplier || 2}X POINTS — BONUS QUESTION</Badge>}
          <div className="preview-q" style={{ marginTop: 12 }}>{preview.question.text || <em>Untitled question</em>}</div>
          {preview.question.image && <img src={preview.question.image} alt="Question" style={{ maxWidth: '100%', borderRadius: 12, marginBottom: 12 }} />}
          <div className="preview-options">
            {preview.question.options.map((option, optionIndex) => (
              <div className={`preview-option ${preview.question.correctIndex === optionIndex ? 'correct' : ''}`} key={optionIndex}>
                <span className="dot">{LETTERS[optionIndex]}</span>
                {option.text || <em>Empty option</em>}
              </div>
            ))}
          </div>
          <p className="text-muted" style={{ fontSize: 12, marginTop: 16 }}>
            Base points: {preview.question.basePoints} · Bonus multiplier: {preview.question.bonus ? `×${preview.question.bonusMultiplier || 2}` : 'none'}
          </p>
        </>}
      </Modal>

      <Modal
        open={fullPreview}
        onClose={() => setFullPreview(false)}
        title="Full quiz preview"
        size="lg"
        footer={<Button variant="ghost" onClick={() => setFullPreview(false)}>Close</Button>}
      >
        <h3 style={{ marginBottom: 4 }}>{quiz.title || 'Untitled quiz'}</h3>
        <p className="text-muted" style={{ fontSize: 12.5 }}>
          {competitive ? `${quiz.roundCount} rounds · ${quiz.questionsPerRound} questions per round · ` : ''}{quiz.description}
        </p>
        {quiz.questions.map((question, index) => (
          <div className="preview-item" key={index}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
              <span className="q-number" style={{ width: 26, height: 26 }}>{index + 1}</span>
              {competitive && <Badge tone="violet">R{Math.floor(index / quiz.questionsPerRound) + 1}</Badge>}
              <strong style={{ fontSize: 13 }}>{question.text || <em className="text-muted">No question text</em>}</strong>
              {question.bonus && <Badge tone="special">{question.bonusMultiplier || 2}X</Badge>}
            </div>
            <div className="preview-options">
              {question.options.map((option, optionIndex) => (
                <div className={`preview-option ${question.correctIndex === optionIndex ? 'correct' : ''}`} key={optionIndex}>
                  <span className="dot">{LETTERS[optionIndex]}</span> {option.text || '—'}
                </div>
              ))}
            </div>
          </div>
        ))}
      </Modal>

      <Modal
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        title="Create a quiz with AI"
        footer={
          <>
            <Button variant="ghost" onClick={() => setAiOpen(false)}>Cancel</Button>
            <Button onClick={generateAiQuiz} loading={aiBusy} disabled={aiBusy}>
              <Sparkles size={16} /> Generate quiz
            </Button>
          </>
        }
      >
        <div className="alert alert-info" style={{ marginBottom: 14 }}>
          <Sparkles size={17} />
          <div>Enter a topic and an OpenAI-compatible API key. The key stays in this browser and is never saved on the server. Generated questions replace the current draft.</div>
        </div>
        <div className="form-grid">
          <Field label="Topic" required className="full">
            <input
              value={aiTopic}
              onChange={(event) => setAiTopic(event.target.value)}
              placeholder="e.g. World War II, photosynthesis, cricket, algebra"
            />
          </Field>
          <Field
            label={competitive ? 'Questions per round' : 'Number of questions'}
            hint={competitive ? `The AI must return ${clampCount(aiCount, MODE_COMPETITIVE, quiz.questionsPerRound) * COMPETITIVE_ROUNDS} unique questions.` : undefined}
          >
            <input
              type="number"
              min={MIN_QUESTION_COUNT}
              max={competitive ? MAX_COMPETITIVE_PER_ROUND : MAX_QUESTION_COUNT}
              value={aiCount}
              onChange={(event) => setAiCount(event.target.value)}
            />
          </Field>
          <Field label="Difficulty">
            <select value={aiDifficulty} onChange={(event) => setAiDifficulty(event.target.value)}>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </Field>
          <Field
            label="AI preset"
            className="full"
            hint="Groq uses your free key. Normal keeps the original OpenAI defaults."
          >
            <select value={aiPresetId} onChange={(event) => applyAiPreset(event.target.value)}>
              {aiPresets.map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          </Field>
          <Field label="API key" required className="full">
            <input
              type="password"
              value={aiKey}
              onChange={(event) => setAiKey(event.target.value)}
              placeholder="sk-..."
              autoComplete="off"
            />
          </Field>
          <Field label="Model" className="full">
            <input value={aiModel} onChange={(event) => setAiModel(event.target.value)} placeholder="gpt-4o-mini" />
          </Field>
          <Field label="API base URL" className="full" hint="Any OpenAI-compatible endpoint. Leave as-is for OpenAI.">
            <input value={aiBaseUrl} onChange={(event) => setAiBaseUrl(event.target.value)} placeholder="https://api.openai.com/v1" />
          </Field>
        </div>
        <label className="check-row" style={{ marginTop: 14 }}>
          <input type="checkbox" checked={aiRemember} onChange={(event) => setAiRemember(event.target.checked)} />
          Remember key/model on this device
        </label>
      </Modal>
    </>
  )
}

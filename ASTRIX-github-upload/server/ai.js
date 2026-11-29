const DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_MODEL = 'gpt-4o-mini'
const MAX_QUESTIONS = 50
const MAX_COMPETITIVE_PER_ROUND = 12
const COMPETITIVE_ROUNDS = 4

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function clamp(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function parseContent(content) {
  let text = String(content || '').trim()
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) text = text.slice(first, last + 1)
  return JSON.parse(text)
}

function normalizeOption(option, index) {
  if (typeof option === 'string') return cleanText(option)
  if (option && typeof option === 'object') return cleanText(option.text ?? option.label ?? option.option)
  return ''
}

/**
 * Generate a quiz draft through any OpenAI-compatible chat completions API.
 * The API key is supplied per request and is never stored by the server.
 *
 * Competitive drafts contain four fresh question blocks; casual drafts are a
 * single round. Position order in the returned array is the round order the
 * engine uses, so every block must stay grouped together.
 */
export async function generateQuizWithAI(payload = {}) {
  const topic = cleanText(payload.topic)
  if (!topic) throw Object.assign(new Error('Enter a topic for the AI quiz.'), { status: 400 })

  const apiKey = cleanText(payload.apiKey)
  if (!apiKey) throw Object.assign(new Error('Enter an API key. The key is sent only to this Creator PC and is not saved.'), { status: 400 })

  const competitive = payload.mode === 'competitive'
  const roundCount = competitive ? COMPETITIVE_ROUNDS : 1
  const perRound = clamp(
    payload.questionsPerRound ?? payload.questionCount,
    3,
    competitive ? MAX_COMPETITIVE_PER_ROUND : MAX_QUESTIONS,
    10,
  )
  const totalQuestions = perRound * roundCount
  const baseUrl = cleanText(payload.baseUrl) || DEFAULT_BASE_URL
  const model = cleanText(payload.model) || DEFAULT_MODEL
  const difficulty = ['easy', 'medium', 'hard'].includes(payload.difficulty) ? payload.difficulty : 'medium'
  const basePoints = clamp(payload.basePoints, 1, 1_000_000, 100)
  const bonusMultiplier = clamp(payload.bonusMultiplier, 2, 5, 2)

  const system = [
    'You create quiz questions for a live competition app.',
    'Return ONLY a single JSON object. No markdown, no commentary.',
    'The JSON must match this exact shape:',
    '{"title":string,"description":string,"category":string,"questions":[',
    '{"text":string,"options":[string,string,string,string],"correctIndex":number,',
    '"bonus":boolean,"bonusMultiplier":number,"basePoints":number,"timeLimit":number|null}]}',
    `Rules: exactly ${totalQuestions} questions, in the order they will be played;`,
    '2 to 4 answer options per question; correctIndex is the zero-based index of the correct option;',
    'keep answers factually accurate; mark roughly every fifth question as bonus; timeLimit may be null.',
  ]
  if (competitive) {
    system.push(
      `This is a ${roundCount}-round tournament with ${perRound} questions per round.`,
      `Group the questions by round: questions 1-${perRound} are round 1, ${perRound + 1}-${perRound * 2} are round 2,`,
      `and so on. Every round must contain fresh questions that do not repeat an earlier round.`,
      'Include a "round" number from 1 to 4 on every question.',
    )
  }
  const systemPrompt = system.join(' ')

  const userLines = [
    `Topic: ${topic}`,
    `Number of questions: ${totalQuestions}`,
    `Difficulty: ${difficulty}`,
    `Base points per question: ${basePoints}`,
    `Bonus multiplier: ${bonusMultiplier}`,
  ]
  if (competitive) userLines.push(`Rounds: ${roundCount}`, `Questions per round: ${perRound}`)
  const user = userLines.join('\n')

  let response
  try {
    response = await fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.7,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: user },
        ],
      }),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    throw Object.assign(new Error(`Could not reach the AI provider: ${error.message}`), { status: 502 })
  }

  const raw = await response.text()
  if (!response.ok) {
    let message = raw.slice(0, 300)
    try { message = JSON.parse(raw)?.error?.message || message } catch { /* keep raw */ }
    throw Object.assign(new Error(`AI provider error (${response.status}): ${message}`), { status: 502 })
  }

  let parsed
  try {
    parsed = parseContent(JSON.parse(raw).choices?.[0]?.message?.content)
  } catch (error) {
    throw Object.assign(new Error(`AI returned invalid JSON: ${error.message}`), { status: 502 })
  }

  const sourceQuestions = Array.isArray(parsed.questions) ? parsed.questions : []
  const questions = []
  for (let index = 0; index < Math.min(totalQuestions, sourceQuestions.length); index += 1) {
    const item = sourceQuestions[index] || {}
    const options = (Array.isArray(item.options) ? item.options : [])
      .map(normalizeOption)
      .filter(Boolean)
      .slice(0, 4)
    if (!cleanText(item.text) || options.length < 2) continue

    let correctIndex = Number(item.correctIndex)
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      const correctText = cleanText(item.correctAnswer ?? item.answer)
      correctIndex = options.findIndex((option) => option.toLowerCase() === correctText.toLowerCase())
    }
    if (correctIndex < 0) correctIndex = 0

    const isBonus = item.bonus === true || (item.bonus === undefined && index % 5 === 4)
    questions.push({
      round: competitive ? Math.floor(index / perRound) + 1 : 1,
      text: cleanText(item.text),
      image: '',
      basePoints: clamp(item.basePoints, 1, 1_000_000, basePoints),
      timeLimit: item.timeLimit === null || item.timeLimit === undefined || item.timeLimit === ''
        ? null
        : clamp(item.timeLimit, 1, 3600, null),
      bonus: isBonus,
      bonusMultiplier: isBonus ? clamp(item.bonusMultiplier, 2, 5, bonusMultiplier) : bonusMultiplier,
      correctIndex,
      options: options.map((text) => ({ text })),
    })
  }

  if (competitive && questions.length !== totalQuestions) {
    throw Object.assign(new Error(
      `The AI returned ${questions.length} valid questions, but a tournament needs ${totalQuestions} (${perRound} per round × ${roundCount} rounds). Try again with a clearer topic.`,
    ), { status: 502 })
  }
  if (!competitive && questions.length < 3) {
    throw Object.assign(new Error('The AI did not return enough valid questions. Try again with a clearer topic.'), { status: 502 })
  }

  return {
    title: cleanText(parsed.title) || `${topic} Quiz`,
    description: cleanText(parsed.description) || `An AI-generated quiz about ${topic}.`,
    category: cleanText(parsed.category) || topic,
    mode: competitive ? 'competitive' : 'casual',
    roundCount,
    questionsPerRound: perRound,
    questionCount: questions.length,
    requiredQuestionCount: totalQuestions,
    questions,
  }
}

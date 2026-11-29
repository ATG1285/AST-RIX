import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { io } from 'socket.io-client'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(__dirname, '..')
const dbPath = path.join(root, 'data', 'smoke.db')
for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true })
const port = 3101
const base = `http://localhost:${port}`

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function request(reqPath, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(`${base}/api${reqPath}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(`${reqPath}: ${data.error}`)
  return data
}

function waitForState(client, predicate, label, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let lastState = null
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}. Last: ${JSON.stringify(lastState)?.slice(0, 600)}`)), timeoutMs)
    const handler = (state) => {
      lastState = state
      if (predicate(state)) {
        clearTimeout(timer)
        client.off('state', handler)
        resolve(state)
      }
    }
    client.on('state', handler)
  })
}

function connect(role, payload) {
  const socket = io(base, { transports: ['websocket'], reconnection: false })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Socket ${role} connect timeout`)), 5000)
    socket.on('connect', () => {
      const ready = waitForState(socket, (state) => state && !state.error, `${role} state`)
      socket.emit('subscribe', { quizId: payload.quizId, role, ...payload })
      ready.then((state) => { clearTimeout(timer); resolve({ socket, state }) }).catch(reject)
    })
    socket.on('connect_error', reject)
  })
}

const sockets = []
const server = spawn(process.execPath, ['server/index.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), AST_RIX_DB_PATH: dbPath },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverLog = ''
server.stdout.on('data', (chunk) => { serverLog += chunk.toString() })
server.stderr.on('data', (chunk) => { serverLog += chunk.toString() })

try {
  let healthy = false
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      await request('/health')
      healthy = true
      break
    } catch {
      await sleep(150)
    }
  }
  if (!healthy) throw new Error(`Server did not start:\n${serverLog}`)

  const config = await request('/config')
  if (!('shareUrl' in config) || !('publicOrigin' in config)) throw new Error('Config is missing join-link settings')

  const quiz = await request('/quizzes/sample', { method: 'POST', body: {} })
  if (quiz.questions.length !== 20) throw new Error('Sample quiz is not 20 questions')
  const ownerHeaders = { 'x-owner-key': quiz.ownerKey }

  const people = await Promise.all(['Arun', 'Karthik', 'Rahul'].map((name) =>
    request('/participants/register', { method: 'POST', body: { code: quiz.accessCode, name } })))

  const host = await connect('host', { quizId: quiz.id, ownerKey: quiz.ownerKey })
  const players = await Promise.all(people.map((person) =>
    connect('participant', { quizId: quiz.id, token: person.token })))
  sockets.push(host.socket, ...players.map((player) => player.socket))

  const questionWaits = players.map((player) =>
    waitForState(player.socket, (state) => state.quiz?.phase === 'question' && state.question?.position === 1, 'question start'))
  await request(`/host/${quiz.id}/start`, { method: 'POST', headers: ownerHeaders, body: {} })

  const questionStates = await Promise.all(questionWaits)
  if (questionStates.some((state) => state.question.correctOptionId !== undefined)) {
    throw new Error('Correct answer leaked before reveal')
  }

  // Each participant can receive a different question at the same round, so
  // answer options and result payloads must be resolved per player.
  const questionIdByPlayer = questionStates.map((state) => state.question.id)
  const correctByPlayer = questionStates.map((state) => state.question.options[0].id)
  const wrongByPlayer = questionStates.map((state) => state.question.options[1].id)
  for (let index = 0; index < players.length; index += 1) {
    const optionId = index === 2 ? wrongByPlayer[index] : correctByPlayer[index]
    await request(`/play/${people[index].token}/answer`, { method: 'POST', body: { optionId } })
  }

  const results = await Promise.all(players.map((player, index) =>
    waitForState(player.socket, (state) =>
      state.quiz?.phase === 'result' && state.result?.questionId === questionIdByPlayer[index], 'synchronized result')))
  const entriesQ1 = Array.from(new Map(
    results.flatMap((state) => state.result.entries).map((entry) => [entry.participantId, entry]),
  ).values())
  const arunResult = entriesQ1.find((entry) => entry.name === 'Arun')
  const karthikResult = entriesQ1.find((entry) => entry.name === 'Karthik')
  const rahulResult = entriesQ1.find((entry) => entry.name === 'Rahul')
  if (arunResult.earnedPoints !== 100 || karthikResult.earnedPoints !== 90 || rahulResult.earnedPoints !== 0) {
    throw new Error(`Wrong speed-based points: ${JSON.stringify(entriesQ1)}`)
  }
  if (rahulResult.answerOrder !== null) throw new Error('Incorrect answer consumed a scoring position')
  if (results.some((state, index) => state.result.questionNumber !== 1
    || !state.result.entries.some((entry) => entry.participantId === people[index].participant.participantId))) {
    throw new Error('Participant result did not match their round and question variant')
  }
  const scoreAfterQ1 = results.map((state) => state.participant.totalScore)

  const nextWait = waitForState(players[0].socket, (state) => state.quiz?.phase === 'question' && state.question?.position === 2, 'question 2')
  await request(`/host/${quiz.id}/next`, { method: 'POST', headers: ownerHeaders, body: {} })
  const nextState = await nextWait
  const q2CorrectId = nextState.question.options[0].id
  const q2QuestionId = nextState.question.id

  // Player-facing quiz payload now carries instructions, bonus positions,
  // theme and audio flags so the Player App can brief and style itself.
  const publicQuiz = await request(`/quizzes/by-code/${quiz.accessCode}`)
  if (!publicQuiz.theme?.primary || !publicQuiz.audio || !Array.isArray(publicQuiz.bonusQuestions)) {
    throw new Error('Public quiz payload is missing theme, audio or bonus questions')
  }

  // The organizer can always see every variant's answer, while players still cannot.
  const hostBeforeReveal = await request(`/host/${quiz.id}/state`, { headers: ownerHeaders })
  if (!hostBeforeReveal.questionVariants?.some((variant) =>
    variant.id === q2QuestionId && variant.correctOptionId === q2CorrectId && variant.correctAnswer)) {
    throw new Error('Host answer is missing from the control panel')
  }
  if (hostBeforeReveal.participants.length !== 3 || hostBeforeReveal.participants.some(
    (person) => !person.questionText || !person.correctAnswer)) {
    throw new Error('Host is missing a question or answer for an attending participant')
  }
  if (nextState.question.correctOptionId !== undefined) {
    throw new Error('Correct answer leaked to players before reveal')
  }

  // A private reveal shows the result only to the answered player.
  await request(`/play/${people[0].token}/answer`, { method: 'POST', body: { optionId: q2CorrectId } })
  const privateWaits = players.map((player, index) => waitForState(
    player.socket,
    (state) => state.quiz?.phase === 'question' && (
      index === 0
        ? state.result?.personalized === true && state.result?.questionId === q2QuestionId
        : state.result === null
    ),
    'private reveal',
  ))
  await request(`/host/${quiz.id}/reveal-player`, {
    method: 'POST',
    headers: ownerHeaders,
    body: { participantId: people[0].participant.participantId },
  })
  const privateStates = await Promise.all(privateWaits)
  if (privateStates[0].result.entries.length !== 1 || privateStates[0].result.entries[0].status !== 'correct') {
    throw new Error('Privately revealed player did not receive their own result')
  }
  if (privateStates[0].participant.totalScore !== scoreAfterQ1[0] + 100) {
    throw new Error('Privately revealed score is incorrect')
  }
  if (privateStates.some((state, index) => index > 0 && (
    state.result !== null || state.participant.totalScore !== scoreAfterQ1[index]
  ))) {
    throw new Error('Private reveal leaked to other participants')
  }
  const hostAfterPrivate = await request(`/host/${quiz.id}/state`, { headers: ownerHeaders })
  if (hostAfterPrivate.quiz.phase !== 'question' || hostAfterPrivate.participants[0].revealedCurrent !== true) {
    throw new Error('Private reveal changed the quiz phase or host flag')
  }

  // Proctoring endpoint: leaving the tab is logged with identity, mistake and
  // punishment in the organizer's state.
  const violation = await request(`/play/${people[0].token}/violation`, {
    method: 'POST',
    body: { type: 'tab_switch', detail: 'Opened another tab' },
  })
  if (!violation.recorded || violation.penaltyPoints !== 100) {
    throw new Error(`Proctoring penalty was not applied: ${JSON.stringify(violation)}`)
  }
  const hostWithFlags = await request(`/host/${quiz.id}/state`, { headers: ownerHeaders })
  const flag = hostWithFlags.violations?.[0]
  if (!flag || flag.name !== 'Arun' || flag.participantId !== people[0].participant.participantId
    || !flag.mistake || !flag.punishment || !flag.punishment.includes('100 points')) {
    throw new Error(`Organizer proctoring flag is incomplete: ${JSON.stringify(flag)}`)
  }
  if (!hostWithFlags.participants[0].violationCount || !hostWithFlags.participants[0].penaltyPoints) {
    throw new Error('Participant row is missing the proctoring flag')
  }

  // Reveal all must close the question before everyone has answered. Each
  // variant only lists the participants assigned to it, so aggregate them.
  const revealWaits = players.map((player) => waitForState(
    player.socket, (state) => state.quiz?.phase === 'result' && state.result?.reason === 'host', 'host reveal'))
  await request(`/host/${quiz.id}/reveal`, { method: 'POST', headers: ownerHeaders, body: {} })
  const revealedStates = await Promise.all(revealWaits)
  const revealedEntries = Array.from(new Map(
    revealedStates.flatMap((state) => state.result.entries).map((entry) => [entry.participantId, entry]),
  ).values())
  if (revealedEntries.filter((entry) => entry.status === 'unanswered').length !== 2) {
    throw new Error('Host reveal did not count unanswered players')
  }
  if (revealedEntries.length !== 3) throw new Error('Reveal all did not include every participant')

  await request(`/host/${quiz.id}/end`, { method: 'POST', headers: ownerHeaders, body: {} })
  const final = await request(`/results/${quiz.id}`)
  if (final.participants.length !== 3 || final.podium.length !== 3) throw new Error('Final leaderboard incomplete')
  if (final.participants[0].name !== 'Arun') throw new Error('Winner ranking incorrect')

  const stats = await request('/dashboard')
  if (stats.counts.completedQuizzes !== 1) throw new Error('Dashboard stats not updated')

  // Organizer kick removes access while keeping the identity/flag visible.
  await request(`/host/${quiz.id}/kick`, {
    method: 'POST',
    headers: ownerHeaders,
    body: { participantId: people[2].participant.participantId },
  })
  const hostAfterKick = await request(`/host/${quiz.id}/state`, { headers: ownerHeaders })
  if (!hostAfterKick.participants.find((person) => person.participantId === people[2].participant.participantId)?.kicked) {
    throw new Error('Kick action did not mark the participant as removed')
  }

  console.log('SMOKE TEST PASSED')
  console.log(JSON.stringify({
    quiz: quiz.title,
    code: quiz.accessCode,
    participants: people.map((person) => person.participant.participantId),
    firstQuestionPoints: results[0].result.entries.map((entry) => `${entry.name}:${entry.earnedPoints}`),
    podium: final.podium.map((person) => `${person.rank}. ${person.name} (${person.totalScore})`),
  }, null, 2))
} finally {
  for (const socket of sockets) socket.disconnect()
  server.kill('SIGTERM')
  await sleep(300)
}

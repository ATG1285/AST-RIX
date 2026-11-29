import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { makeAccessCode, randomToken, safeJsonParse } from './utils.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dataDir = path.join(__dirname, '..', 'data')
fs.mkdirSync(dataDir, { recursive: true })
const dbPath = process.env.AST_RIX_DB_PATH || path.join(dataDir, 'ast-rix.db')

export const db = new DatabaseSync(dbPath)

db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')
db.exec('PRAGMA busy_timeout = 5000')

db.exec(`
CREATE TABLE IF NOT EXISTS quizzes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'General',
  cover_image TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  access_code TEXT NOT NULL UNIQUE,
  owner_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  phase TEXT NOT NULL DEFAULT 'registration',
  registration_open INTEGER NOT NULL DEFAULT 0,
  timer_enabled INTEGER NOT NULL DEFAULT 1,
  total_quiz_duration INTEGER NOT NULL DEFAULT 1800,
  question_duration INTEGER NOT NULL DEFAULT 30,
  auto_progression INTEGER NOT NULL DEFAULT 0,
  result_display_duration INTEGER NOT NULL DEFAULT 12,
  current_question INTEGER NOT NULL DEFAULT -1,
  question_deadline INTEGER,
  quiz_deadline INTEGER,
  quiz_remaining_ms INTEGER,
  question_remaining_ms INTEGER,
  next_due_at INTEGER,
  next_remaining_ms INTEGER,
  started_at INTEGER,
  ended_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quizzes_status ON quizzes(status);
CREATE INDEX IF NOT EXISTS idx_quizzes_code ON quizzes(access_code);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  text TEXT NOT NULL,
  image TEXT NOT NULL DEFAULT '',
  base_points INTEGER NOT NULL DEFAULT 100,
  time_limit INTEGER,
  correct_option_id INTEGER,
  UNIQUE(quiz_id, position)
);
CREATE INDEX IF NOT EXISTS idx_questions_quiz ON questions(quiz_id);

CREATE TABLE IF NOT EXISTS options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_options_question ON options(question_id);

CREATE TABLE IF NOT EXISTS participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  name_normalized TEXT NOT NULL,
  session_token TEXT NOT NULL UNIQUE,
  joined_at INTEGER NOT NULL,
  kicked_at INTEGER,
  total_score INTEGER NOT NULL DEFAULT 0,
  completion_time_ms INTEGER,
  final_rank INTEGER,
  UNIQUE(quiz_id, name_normalized)
);
CREATE INDEX IF NOT EXISTS idx_participants_quiz ON participants(quiz_id);

CREATE TABLE IF NOT EXISTS answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  option_id INTEGER,
  selected_text TEXT NOT NULL DEFAULT '',
  is_correct INTEGER NOT NULL DEFAULT 0,
  answer_order INTEGER,
  base_points INTEGER NOT NULL DEFAULT 0,
  multiplier_bps INTEGER NOT NULL DEFAULT 0,
  special_multiplier INTEGER NOT NULL DEFAULT 1,
  earned_points INTEGER NOT NULL DEFAULT 0,
  submitted_at INTEGER NOT NULL,
  UNIQUE(question_id, participant_id)
);
CREATE INDEX IF NOT EXISTS idx_answers_question ON answers(question_id);
CREATE INDEX IF NOT EXISTS idx_answers_participant ON answers(participant_id);

CREATE TABLE IF NOT EXISTS question_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  -- One payload per round and variant: with per-player orders the same
  -- question can be played at different rounds by different participants.
  round_index INTEGER NOT NULL DEFAULT 0,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  calculated_at INTEGER NOT NULL,
  revealed_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  UNIQUE(quiz_id, round_index, question_id)
);

-- Each competitor sees the same set of questions in their own order. Bonus
-- questions only rotate among the bonus slots; normal questions fill the rest.
CREATE TABLE IF NOT EXISTS participant_question_orders (
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  round_index INTEGER NOT NULL,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  PRIMARY KEY (quiz_id, participant_id, round_index)
);
CREATE INDEX IF NOT EXISTS idx_question_orders_round ON participant_question_orders(quiz_id, round_index);

-- Organizer can reveal a finished answer to one participant without showing it
-- to the rest of the room. Rows are scoped to a single quiz question.
CREATE TABLE IF NOT EXISTS participant_reveals (
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  revealed_at INTEGER NOT NULL,
  PRIMARY KEY (quiz_id, question_id, participant_id)
);

-- Proctoring log. One penalty per participant per question; every tab/window
-- exit event is still recorded so the organizer can see repeat offences.
CREATE TABLE IF NOT EXISTS participant_violations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  round_index INTEGER NOT NULL,
  question_id INTEGER REFERENCES questions(id) ON DELETE SET NULL,
  violation_type TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  penalty_points INTEGER NOT NULL DEFAULT 0,
  barred_round INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_violations_quiz ON participant_violations(quiz_id);
CREATE INDEX IF NOT EXISTS idx_violations_participant ON participant_violations(quiz_id, participant_id);

CREATE TABLE IF NOT EXISTS id_counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);
INSERT OR IGNORE INTO id_counters(name, value) VALUES ('participant', 0);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`)

// Lightweight migration for databases created before quiz_deadline existed.
try {
  db.exec('ALTER TABLE quizzes ADD COLUMN quiz_deadline INTEGER')
} catch {
  /* column already present */
}
try {
  db.exec('ALTER TABLE quizzes ADD COLUMN quiz_remaining_ms INTEGER')
} catch {
  /* column already present */
}

// Lightweight migrations for configurable quiz length, bonus questions,
// per-quiz theming and audio. Each is intentionally independent so an older
// database can be upgraded in place without losing existing quizzes.
const MIGRATIONS = [
  'ALTER TABLE quizzes ADD COLUMN question_count INTEGER NOT NULL DEFAULT 20',
  'ALTER TABLE quizzes ADD COLUMN theme_primary TEXT NOT NULL DEFAULT \'#7c5cff\'',
  'ALTER TABLE quizzes ADD COLUMN theme_secondary TEXT NOT NULL DEFAULT \'#38bdf8\'',
  'ALTER TABLE quizzes ADD COLUMN theme_background TEXT NOT NULL DEFAULT \'#0c1026\'',
  'ALTER TABLE quizzes ADD COLUMN theme_font TEXT NOT NULL DEFAULT \'Modern\'',
  'ALTER TABLE quizzes ADD COLUMN sound_enabled INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE quizzes ADD COLUMN music_enabled INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE questions ADD COLUMN is_bonus INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE questions ADD COLUMN bonus_multiplier INTEGER NOT NULL DEFAULT 2',
  'ALTER TABLE participants ADD COLUMN kicked_at INTEGER',
  // Casual vs competitive tournament mode. Existing quizzes stay casual/one round.
  'ALTER TABLE quizzes ADD COLUMN mode TEXT NOT NULL DEFAULT \'casual\'',
  'ALTER TABLE quizzes ADD COLUMN round_count INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE quizzes ADD COLUMN anti_cheat_enabled INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE quizzes ADD COLUMN current_round INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE quizzes ADD COLUMN initial_participant_count INTEGER NOT NULL DEFAULT 0',
  // Per-round tournament state.
  'ALTER TABLE participants ADD COLUMN round_score INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE participants ADD COLUMN active INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE participants ADD COLUMN round_reached INTEGER NOT NULL DEFAULT 1',
  'ALTER TABLE participants ADD COLUMN eliminated_round INTEGER',
  'ALTER TABLE participants ADD COLUMN qualified_from_round INTEGER',
  'ALTER TABLE participants ADD COLUMN round_scores TEXT NOT NULL DEFAULT \'[]\'',
  // Host-created bot players. Accuracy is a 0-100 chance of choosing the
  // correct option; the due timestamp keeps bot answers aligned with a live
  // question even if the Creator app restarts mid-round.
  'ALTER TABLE participants ADD COLUMN is_ai INTEGER NOT NULL DEFAULT 0',
  'ALTER TABLE participants ADD COLUMN ai_accuracy INTEGER',
  'ALTER TABLE participants ADD COLUMN ai_answer_due_at INTEGER',
]
for (const statement of MIGRATIONS) {
  try {
    db.exec(statement)
  } catch {
    /* column already present */
  }
}

// Results used to be keyed by question alone. Per-player orders require one
// payload per round and variant, so rebuild the table while preserving data.
const resultColumns = db.prepare('PRAGMA table_info(question_results)').all()
if (!resultColumns.some((column) => column.name === 'round_index')) {
  db.exec(`
    BEGIN IMMEDIATE;
    ALTER TABLE question_results RENAME TO question_results_old;
    CREATE TABLE question_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      round_index INTEGER NOT NULL DEFAULT 0,
      question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
      calculated_at INTEGER NOT NULL,
      revealed_at INTEGER NOT NULL,
      payload TEXT NOT NULL,
      UNIQUE(quiz_id, round_index, question_id)
    );
    INSERT INTO question_results(quiz_id, round_index, question_id, calculated_at, revealed_at, payload)
      SELECT r.quiz_id, COALESCE(q.position - 1, 0), r.question_id, r.calculated_at, r.revealed_at, r.payload
      FROM question_results_old r
      LEFT JOIN questions q ON q.id = r.question_id;
    DROP TABLE question_results_old;
    COMMIT;
  `)
}

// Existing quizzes should keep their familiar 5th/10th/15th/20th bonus rounds,
// but only once — creators are free to uncheck any bonus question afterwards.
try {
  const migrated = db.prepare("SELECT value FROM settings WHERE key = 'bonus_migration_done'").get()
  if (!migrated) {
    db.exec(`
      UPDATE questions
      SET is_bonus = 1, bonus_multiplier = 2
      WHERE (position % 5) = 0 AND is_bonus = 0
    `)
    db.prepare("INSERT INTO settings(key, value) VALUES ('bonus_migration_done', 'true')").run()
  }
} catch {
  /* migration is best-effort */
}

const DEFAULT_SETTINGS = {
  default_base_points: '100',
  default_question_duration: '30',
  default_result_display: '12',
  default_question_count: '20',
  default_bonus_multiplier: '2',
  auto_progression: 'false',
  timer_enabled: 'true',
  accent_color: '#7c5cff',
  organizer_name: 'Organizer',
  sound_enabled: 'true',
  music_enabled: 'true',
}

for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
  db.prepare('INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)').run(key, value)
}

export function withTransaction(fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* nothing to roll back */
    }
    throw error
  }
}

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all()
  const out = {}
  for (const row of rows) out[row.key] = row.value
  return out
}

export function setSettings(values) {
  const stmt = db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  withTransaction(() => {
    for (const [key, value] of Object.entries(values)) stmt.run(key, String(value))
  })
}

/** Atomically allocates the next global participant number. Must be called inside a transaction. */
export function nextParticipantNumber() {
  const row = db.prepare("UPDATE id_counters SET value = value + 1 WHERE name = 'participant' RETURNING value").get()
  return row.value
}

export function uniqueAccessCode() {
  const exists = db.prepare('SELECT 1 FROM quizzes WHERE access_code = ?')
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const code = makeAccessCode()
    if (!exists.get(code)) return code
  }
  return `${makeAccessCode(4)}${Date.now().toString().slice(-2)}`
}

export function newOwnerKey() {
  return randomToken(20)
}

export function getQuestionResult(quizId, questionId, round) {
  const row = db
    .prepare('SELECT payload FROM question_results WHERE quiz_id = ? AND round_index = ? AND question_id = ?')
    .get(quizId, round ?? 0, questionId)
  return row ? safeJsonParse(row.payload) : null
}

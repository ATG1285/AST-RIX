import { useEffect, useState } from 'react'
import { Save, Info, Sparkles, Palette, Timer, Trophy, Music2, Volume2, ListChecks } from 'lucide-react'
import { api } from '../api.js'
import {
  Button, Card, Field, Alert, PageHeader, Spinner, Badge,
} from '../components/UI.jsx'
import { questionPointsTable } from '../scoring.js'

export default function Settings() {
  const [settings, setSettings] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    api('/settings').then((data) => {
      setSettings(data)
      if (data.accent_color) document.documentElement.style.setProperty('--accent', data.accent_color)
    }).catch((err) => setError(err.message))
  }, [])

  if (!settings) return <Spinner label="Loading settings…" />

  const set = (key, value) => { setSettings((current) => ({ ...current, [key]: value })); setSaved(false) }

  const save = async () => {
    setSaving(true)
    setError('')
    setSaved(false)
    try {
      const updated = await api('/settings', { method: 'PUT', body: settings })
      setSettings(updated)
      document.documentElement.style.setProperty('--accent', updated.accent_color)
      setSaved(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const bonusMultiplier = Number(settings.default_bonus_multiplier) || 2
  const table = questionPointsTable(100, true, bonusMultiplier)

  return (
    <>
      <PageHeader
        eyebrow="Preferences"
        title="Settings"
        subtitle="Defaults for new quizzes and the look of your organizer workspace."
        actions={<Button onClick={save} loading={saving}><Save size={16} /> Save settings</Button>}
      />
      {error && <Alert tone="danger">{error}</Alert>}
      {saved && <Alert tone="success">Settings saved successfully.</Alert>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 18 }}>
        <Card>
          <h2 style={{ marginBottom: 4 }}><Timer size={17} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Quiz defaults</h2>
          <p className="text-muted" style={{ fontSize: 12, marginBottom: 18 }}>Applied automatically when you create a new quiz.</p>
          <div className="form-grid">
            <Field label="Default base points">
              <input type="number" min="1" value={settings.default_base_points} onChange={(e) => set('default_base_points', e.target.value)} />
            </Field>
            <Field label="Default number of questions" hint="3–50; creators can still choose any length per quiz.">
              <input type="number" min="3" max="50" value={settings.default_question_count ?? 20} onChange={(e) => set('default_question_count', e.target.value)} />
            </Field>
            <Field label="Default bonus multiplier" hint="Used when a creator marks a question as bonus.">
              <select value={settings.default_bonus_multiplier ?? '2'} onChange={(e) => set('default_bonus_multiplier', e.target.value)}>
                {[2, 3, 4, 5].map((value) => <option key={value} value={value}>{value}X points</option>)}
              </select>
            </Field>
            <Field label="Default question duration (sec)">
              <input type="number" min="5" value={settings.default_question_duration} onChange={(e) => set('default_question_duration', e.target.value)} />
            </Field>
            <Field label="Result display duration (sec)">
              <input type="number" min="3" value={settings.default_result_display} onChange={(e) => set('default_result_display', e.target.value)} />
            </Field>
            <Field label="Organizer name">
              <input value={settings.organizer_name} onChange={(e) => set('organizer_name', e.target.value)} />
            </Field>
          </div>
          <label className="check-row" style={{ marginTop: 12 }}>
            <input type="checkbox" checked={settings.timer_enabled === 'true'} onChange={(e) => set('timer_enabled', String(e.target.checked))} />
            Enable timers by default
          </label>
          <label className="check-row">
            <input type="checkbox" checked={settings.auto_progression === 'true'} onChange={(e) => set('auto_progression', String(e.target.checked))} />
            Auto-advance questions by default
          </label>
          <label className="check-row">
            <input type="checkbox" checked={settings.sound_enabled !== 'false'} onChange={(e) => set('sound_enabled', String(e.target.checked))} />
            <Volume2 size={14} /> Correct-answer sound on by default
          </label>
          <label className="check-row">
            <input type="checkbox" checked={settings.music_enabled !== 'false'} onChange={(e) => set('music_enabled', String(e.target.checked))} />
            <Music2 size={14} /> Lobby & question music on by default
          </label>
        </Card>

        <Card>
          <h2 style={{ marginBottom: 4 }}><Palette size={17} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Appearance</h2>
          <p className="text-muted" style={{ fontSize: 12, marginBottom: 18 }}>Personalize your organizer workspace.</p>
          <Field label="Accent colour">
            <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
              <input type="color" value={settings.accent_color} onChange={(e) => set('accent_color', e.target.value)} style={{ width: 70 }} />
              <input value={settings.accent_color} onChange={(e) => set('accent_color', e.target.value)} />
            </div>
          </Field>
          <div className="alert alert-info" style={{ marginTop: 18 }}>
            <Info size={16} />
            <div>Theme changes apply across the organizer dashboard after saving.</div>
          </div>
          <div style={{ marginTop: 18 }}>
            <h3 style={{ fontSize: 13, marginBottom: 10 }}>Preview</h3>
            <div className="chip-row">
              <Button size="sm">Primary action</Button>
              <Button size="sm" variant="soft">Secondary</Button>
              <Badge tone="violet">Live quiz</Badge>
              <Badge tone="special"><Sparkles size={11} /> Special</Badge>
            </div>
          </div>
        </Card>
      </div>

      <Card style={{ marginTop: 18 }}>
        <div className="section-head">
          <h2><Trophy size={17} style={{ verticalAlign: '-3px', marginRight: 6 }} /> Scoring reference</h2>
          <Badge tone="special">Bonus questions shown (×{bonusMultiplier})</Badge>
        </div>
        <div className="data-table-wrap">
          <table className="data-table" style={{ minWidth: 420 }}>
            <thead><tr><th>Correct answer position</th><th>Speed multiplier</th><th>Normal (100 pts)</th><th>Bonus (100 pts ×{bonusMultiplier})</th></tr></thead>
            <tbody>
              {table.map((row) => (
                <tr key={row.order}>
                  <td>{row.order === 10 ? '10th onwards' : `${row.order}${row.order === 1 ? 'st' : row.order === 2 ? 'nd' : row.order === 3 ? 'rd' : 'th'}`}</td>
                  <td>{row.multiplier}%</td>
                  <td className="score-strong">{Math.round(row.points / 2)}</td>
                  <td className="score-strong">{row.points}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  )
}

# AST RIX — Real-Time Competitive Quiz Platform

A complete full-stack quiz competition system: create quizzes of 3–50 questions, choose any questions as bonus rounds with a 2×–5× multiplier, theme the Player App per quiz, register participants with auto-generated IDs, host live competitions with server-authoritative timers and synchronized result reveals, and publish final leaderboards. Proctoring detects tab/window switching during a live question, forfeits all points for that question, bars the player from the next question, flags every offence in the Creator App with the participant's name, ID, mistake and punishment, and lets the organizer kick a participant from the live quiz.

## Stack

| Layer | Technology |
| --- | --- |
| Frontend | React 19, Vite, React Router, Socket.IO client |
| Backend | Node.js, Express 5, Socket.IO |
| Database | SQLite via Node's built-in `node:sqlite` (no native build step) |

## Run it

```bash
npm install
npm run dev          # API on :3001, Vite UI on :5173
```

Then open **http://localhost:5173**. For a production build:

```bash
npm run build
npm start            # single server serves UI + API on :3001
```

Open **http://localhost:3001**.

## Downloadable Creator App (Windows & macOS)

The Creator App is packaged as a real desktop application for both Windows and macOS. It contains its own backend and SQLite database, so the organizer does not need Node, a terminal, or a browser to host a quiz.

| File | Use |
| --- | --- |
| `dist/AST RIX Creator Setup 1.0.0.exe` | Windows installer with Start Menu and desktop shortcuts |
| `dist/AST RIX Creator-1.0.0-universal.dmg` | macOS installer (Intel and Apple Silicon) |
| `dist/AST RIX Creator-1.0.0-universal.zip` | macOS ZIP build |

On first launch the app:

1. Starts the embedded quiz server on port `3001` (or the next free port).
2. Creates its database in `%APPDATA%\ast-rix\` on Windows or `~/Library/Application Support/AST RIX Creator/` on macOS.
3. Detects your LAN IP and makes copied player links shareable, e.g. `http://192.168.0.5:3001/join.html?code=ABC123`.
4. Opens the Creator App window.

Participants still use the **web Player App** — send them the player link from the host panel and they open it in any browser on a phone, tablet, or PC.

Rebuild the downloadable app after any code change:

```bash
npm run dist:win   # on Windows
npm run dist:mac   # on a Mac — macOS builds cannot be produced on Windows
```

> The macOS build is ad-hoc signed, so on first launch right-click the app and choose **Open**. Windows SmartScreen may show “More info → Run anyway”. Allow inbound TCP port `3001` through the firewall so other devices can reach the Player App and the real-time Socket.IO connection.

For phones on mobile data (not the same Wi-Fi), run `npm run share:desktop` from the project folder on either platform. It auto-detects the port the Creator App is actually using (`3001`, `3002`, …), starts a detached Cloudflare Tunnel that keeps running after the terminal closes, prints the public player link, and saves it to `share-url.txt`. A watchdog restarts the tunnel automatically if it drops. localtunnel is used as a fallback.

### Permanent public link without a domain (recommended)

`trycloudflare.com` quick-tunnel URLs expire when the tunnel restarts. For a **fixed URL with no domain**, use Tailscale Funnel. The Creator PC remains the server; Funnel publishes its local port at `https://<computer>.<tailnet>.ts.net`.

1. Install Tailscale from https://tailscale.com/download and sign in with Google, Microsoft, or GitHub. The launcher can also install it with `winget install Tailscale.Tailscale`.
2. Copy `scripts/tunnel-config.tailscale.example.json` to the app-data folder as `tunnel-config.json`:
   - Windows: `%APPDATA%\ast-rix\tunnel-config.json`
   - macOS/Linux: `~/Library/Application Support/AST RIX Creator/tunnel-config.json` (or `~/.config/AST RIX Creator/tunnel-config.json`)
3. Run `npm run share:desktop`. On Windows, approve the one-time administrator prompt that configures Funnel.

```json
{ "provider": "tailscale" }
```

The URL is permanent for that computer/tailnet and the watchdog restores Funnel if it drops. LAN players still use `http://<PC-IP>:3001/join.html` directly.

### Permanent public link with your own domain

If you do own a domain, a Cloudflare Named Tunnel gives a fixed hostname such as `https://quiz.example.com`:

1. In the Cloudflare dashboard, add the domain and create a **Remote-managed tunnel**.
2. Copy its tunnel token and add the CNAME record Cloudflare shows for your hostname.
3. Put this in `tunnel-config.json` in the app-data folder:

```json
{
  "provider": "cloudflare-named",
  "hostname": "quiz.example.com",
  "tunnelToken": "YOUR_TOKEN"
}
```

Alternatively set `CLOUDFLARE_TUNNEL_TOKEN` and `AST_RIX_PUBLIC_HOST` environment variables. When either permanent config exists, the script no longer starts a quick tunnel.

To use a public tunnel instead of a LAN URL, start `npm run share` and put the HTTPS URL in `%APPDATA%\ast-rix\desktop-config.json` on Windows or `~/Library/Application Support/AST RIX Creator/desktop-config.json` on macOS:

```json
{ "publicOrigin": "https://your-tunnel.loca.lt" }
```

Leave `publicOrigin` empty to auto-detect the LAN address on every launch.

## Two separate apps

There are two independent frontends served by the same backend:

| App | URL | Who uses it | What it can do |
| --- | --- | --- | --- |
| **Creator App** | `/` (`index.html`) | Organizer | Create quizzes, register participants, host, monitor, pause, reveal, see final results |
| **Player App** | `/join.html` (`join.html`) | Participants | Open a shared link, register a name, answer questions, see results. It has no host controls and no dashboard |

The Player App is a completely separate build. Friendly links like `/join/<CODE>` and `/play/<TOKEN>` also load the Player App, so a shared link always lands in the restricted player interface.

### Quiz customization

- **Length:** quick picks for 3, 5, 10, 15 or 20 questions, or any custom count from 3 to 50.
- **Bonus questions:** tick any question and choose 2×, 3×, 4× or 5×. Players see the bonus positions before joining.
- **Controlled reveal:** the correct answer never appears in the Player App until all participants answer, the timer runs out, or the organizer presses **Reveal answer**.
- **Theme:** choose preset colors or custom primary/secondary/background colors and a font. These travel with the quiz into the Player App.
- **AI quiz generation:** in the quiz editor, click **AI from topic**, enter a topic and an OpenAI-compatible API key, and generate a complete draft. The key is sent only to the local Creator server for that request and is not saved there; optionally remember it in the browser. Any OpenAI-compatible model/endpoint can be used.
- **Sound:** lobby music, a question-time pulse, and a correct-answer chime are generated with the Web Audio API — no audio files to download. Players can mute with the speaker button.

### Host the same quiz from another PC

Open the quiz's hosting panel and click **Copy host access link**. It copies a URL like:

```
http://192.168.0.5:5173/host/7#owner=SECRET_KEY
```

Open that link on the other PC. The organizer key is imported into that browser and the link's fragment is removed, so the Creator App there gets full control of the same quiz. Multiple PCs can host simultaneously and all receive the same live Socket.IO updates. Treat the link as a password — anyone who has it can start, pause, and end your quiz.

## Share over LAN or publicly

The dev server binds to `0.0.0.0`, so devices on the same Wi-Fi can open both apps with your computer's LAN address:

```
Creator App:  http://192.168.0.5:5173/
Player App:   http://192.168.0.5:5173/join.html
```

If your IP changes, find it again with `ipconfig` on Windows or `ifconfig` on macOS/Linux. In the host panel, click **Copy player link** to share a direct link such as `http://192.168.0.5:5173/join.html?code=ABC123`. If a device cannot connect, allow inbound TCP port `5173` (and `3001` for production) through the firewall.

For people outside your Wi-Fi:

- Desktop Creator App: `npm run share:desktop` (auto-detects the app's real port, works on Windows and macOS).
- Dev web app: `npm run share` (port `5173`).

Open the printed HTTPS URL plus `/join.html`, then use **Copy player link** in the host panel — the link automatically uses that public origin, e.g. `https://your-tunnel.trycloudflare.com/join.html?code=ABC123`. If localtunnel is used as the fallback it may ask first-time visitors to confirm their IP on a page; follow its instructions once, then reload.

> Organizer keys are stored in the browser's `localStorage` for the origin you use. Create and host a quiz from the same URL (localhost, LAN, or public tunnel) in the same browser, otherwise the host panel will not have permission to control it. Participants only need the player link.

### Quick start

1. Open the **Creator App** dashboard and click **Generate Demo Quiz** (or build your own with 3–50 questions).
2. In the editor, choose the question count, tick any **bonus questions**, set their multiplier, and pick the colors/font/music players will see.
3. Open the hosting panel and click **Copy player link**.
4. Send that link to participants. Each device opens the **Player App**, sees the organizer's instructions and bonus-question list, enters a name, and gets an automatic competitor ID.
5. Click **Start quiz**. Answers stay hidden until everyone answers, the timer expires, or you press **Reveal answer**. Correct answers play a short chime; lobby and question music are synthesized on each device and can be muted by the player.
6. End the quiz to see the podium and full leaderboard in the Creator App.

## Tests

```bash
npm test             # 19 unit + engine integration tests
npm run smoke        # real HTTP + WebSocket multi-participant end-to-end test
```

## Key behaviour

- **Exactly 20 questions** are required before publishing.
- **IDs** (`AST-0001`, …) come from a global atomic counter and are never reused.
- **Duplicate names** are rejected case-insensitively after trimming, enforced by a SQLite unique constraint on `(quiz_id, name_normalized)`.
- **Speed scoring** uses integer basis points: 1st = 100%, 2nd = 90%, …, 9th = 20%, 10th+ = 10%. Incorrect answers score zero and never consume a position. Counters reset for every question.
- **Questions 5, 10, 15, 20** always double the calculated points (multiplier applied exactly once).
- **Result reveal** happens exactly once, when all registered participants have answered or when the server-side timer expires. Correct answers are never sent to clients before the reveal.
- **Timers, pause/resume, auto-progression, duplicate submission rejection, reconnection sync, and final ranking** (points, then fastest completion) are all server-authoritative and persisted.

## Project structure

```
desktop/
  main.cjs              Electron main process: boots server + Creator window
  preload.cjs           Safe bridge for share origin and external links
client/
  index.html            Creator App entry (index.html)
  join.html             Player App entry (join.html)
  src/main.jsx          Creator App bootstrap
  src/App.jsx           Creator routes (dashboard → results)
  src/participant-main.jsx Player App bootstrap
  src/ParticipantApp.jsx   Player routes (join + play only)
  src/pages/            Dashboard, QuizEditor, QuizList, QuizPreview,
                        Participants, Host, Results, Join, Play, Settings
  src/components/       Layout and reusable UI primitives
  src/hooks/            Socket.IO lifecycle hook
server/
  index.js              HTTP + Socket.IO bootstrap and static hosting
  db.js                 SQLite schema and transactions
  scoring.js            Pure scoring maths
  engine.js             Game state machine, timers, reveal, broadcasts
  models.js             Quiz/participant persistence
  routes/api.js         REST endpoints
  test/                 Automated tests
scripts/                End-to-end smoke test
data/                   SQLite database files (gitignored)
```

## Data access

Quiz organizer actions require a per-quiz `owner_key` returned when the quiz is created and stored in the creating browser's `localStorage`. Participant actions require a random session token returned at registration. This prevents browsers from forging points or controlling someone else's competition.

# EduOS — Smart School Result Management System

A full rewrite of the legacy "SRMS v3" PHP application as a modern, fully **local** web application.

- **Frontend:** React 19 + React Router 7 + Vite + vanilla CSS (dark glassmorphism, `#0f172a`)
- **Backend:** Node.js + Express (REST + WebSocket on port **8080**) + Mongoose / MongoDB
- **AI ("BnexusAI"):** local Ollama (default model `gemma4:31b-cloud`) on port **11434** with graceful fallback when Ollama is offline

Everything runs on your machine — no external services required.

---

## Prerequisites

| Tool | Version used |
|------|--------------|
| Node.js | v24.17.0 (anything recent works) |
| MongoDB | 8.x (running as a service on `127.0.0.1:27017`) |
| Ollama  | 0.30.x (optional — needed for BnexusAI features) |

## Setup

1. Install dependencies (this installs root, `client/`, and `server/`):

   ```powershell
   npm run install-all
   ```

2. Make sure MongoDB is running.

3. (Optional) Start Ollama and pull the local model if you want BnexusAI to work:

   ```powershell
   ollama serve
   ollama pull phi3
   ```

   The default model (`gemma4:31B-cloud`) is a **cloud** model — it replies over
   the internet and needs no download (just a signed-in Ollama with internet).
   Pulled models like `phi3` stay selectable in the BnexusAI chat; the dropdown
   lets you switch between all available models.

### Choosing an AI provider

BnexusAI has one interface and three possible sources of inference. The chat
model dropdown shows the models of whichever one is active.

| Configuration | Provider used |
|---------------|---------------|
| A key saved in **Settings → AI** (director) | that school's provider, for every AI feature in the school |
| else `OPENAI_API_KEY` in `server/.env` | that OpenAI-compatible endpoint |
| else `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | Google Gemini |
| else | local Ollama (`OLLAMA_BASE_URL`, default model `OLLAMA_MODEL`) |

Point `OPENAI_BASE_URL` at any OpenAI-compatible gateway to use a different
provider, or set `GEMINI_BASE_URL` / `GEMINI_MODEL` for Gemini. A model picked
in the chat dropdown is sent to that provider and persists for the signed-in
user. Put real keys in `server/.env` only — `server/.env.example` is tracked by
git and must stay empty of secrets.

## Run

Seed the database (drops and recreates all demo data):

```powershell
npm run seed
```

Start both the API server and the Vite dev client:

```powershell
npm run dev
```

- **Client:** http://localhost:5173
- **API / WebSocket:** http://localhost:8080 (health check at `/api/health`)

### Same Wi-Fi / hotspot (phones, tablets, other laptops)

Both servers bind to **0.0.0.0** automatically and advertise the machine's
current IPv4 address, so no IP has to be written into a config file. Vite prints
the address on boot:

```
  Network:  http://192.168.x.x:5173/
```

Open that URL from another device on the same network. The server log also
prints the API address (for example `LAN: http://192.168.x.x:8080`). If Windows
Firewall prompts for Node.js, allow it on Private/Public networks. ngrok keeps
working as before because it still connects to `localhost:5173`; the tunnel host
stays in Vite's allow-list and in the server's CORS origins.

> **PowerShell note:** if `npm` is blocked by the execution policy, invoke it as
> `& "C:\Program Files\nodejs\npm.cmd" <command>`.

## Demo Accounts

| Role | Credentials |
|------|-------------|
| Director (admin) | `director` / `director123` |
| Homeroom teacher | `hroom` / `teacher123` |
| Cafeteria manager | `cafeteria` / `cafeteria123` |
| Student | `STU1001` (or `STU1002`) / `student123` |
| Super admin | `superadmin` / `SuperAdmin@123` (must change on first login) |

Seeded students: `STU1001` (Abebe Kebede) and `STU1002` (Chaltu Bekele).

## AI Practice Quiz (student self-test)

Students can ask BnexusAI to write a quiz on any topic and test themselves:
**Student → Practice Quiz**. They pick a subject, type the topic, choose a
difficulty (easy / medium / hard) and a length (3–20 questions), then answer and
get instant grading with a per-question explanation.

- `POST /api/quiz/generate` persists the request first and generates in the
  background, so a quiz keeps being written through a refresh or a closed tab.
  The client polls `GET /api/quiz/:id` until it settles.
- The correct answers are stripped from every response until the attempt is
  submitted, and grading happens server-side — a client cannot read the answers
  ahead of time or post its own score.
- These quizzes are practice only: nothing is written to `Mark` and no
  `ExamSession` is created, so a quiz can never affect an official result.
- Generation is rate limited per IP (`quiz.generate` scope, 20 per 10 minutes),
  kept separate from the login budget.

## Exam Calculator (creator-controlled, password protected)

Exam creators decide whether a given exam offers an on-screen calculator. When
they do, they also set that exam's own password, and a student must type it to
open the calculator — so one student cannot unlock it and walk away from the desk
with it still open.

- Enable it while creating or editing an exam (`Calculator: Password protected`).
  Turning it off discards the stored password.
- The password is stored as a bcrypt hash and is never returned by any endpoint.
  A `toJSON` transform on the `Exam` schema strips `calculatorPasswordHash` from
  every response, including the student exam-session payload.
- Leaving the password blank when editing keeps the current one, so renaming an
  exam cannot lock the class out of the calculator.
- `POST /api/exams/calculator/unlock` checks the password server-side, scoped to
  the caller's **own** in-progress session. `POST /api/exams/calculator/lock`
  needs no password — closing the calculator is always allowed.
- 8 wrong guesses close the calculator for that session. This is a calculator
  lockout, **not** a proctoring violation: a mistyped password never increments
  `cheatFlags` and can never contribute to the 10-strike auto-submit.
- Using the calculator is recorded as `calculatorUnlocks` and shown to the
  invigilator on the live monitor as its own column, separate from Violations.
- The maths itself runs through a hand-written expression parser in
  `client/src/utils/calculator.js`, not `eval`/`Function`, so nothing typed into
  the display can execute. Angles default to degrees; a Degrees/Radians toggle is
  in the panel.

## Scripts

| Command | Description |
|---------|-------------|
| `npm run dev` | Run client (5173) + server (8080) together |
| `npm run seed` | Reset and seed the database |
| `npm run build` | Production build of the client |
| `npm run client` / `npm run server` | Run a single side |
| `npm run install-all` | Install root, client, and server deps |
| `npm run lint` | oxlint over client/src, server/src, server/test |
| `npm test` | Server test suite (must run serially — see below) |
| `npm run check` | Lint then test |

> **Why `--test-concurrency=1`:** every test file calls `dropDatabase()` on the
> same `srms_test` database, so running them in parallel makes them delete each
> other's fixtures. Both `npm test` and `npm run check` pass the flag; keep it if
> you change either script.

## Structure

```
├─ server/
│  ├─ src/
│  │  ├─ index.js          Express + WS entrypoint
│  │  ├─ models/           25 Mongoose schemas
│  │  ├─ routes/           auth, admin, student, exam, quiz, chat, bnexus, ...
│  │  ├─ services/         AI (Ollama/OpenAI), grading, behavior, audit
│  │  ├─ middleware/       JWT auth + role guards
│  │  ├─ ws.js             Realtime hub (chat, exam events, admin control)
│  │  └─ seed.js           Demo data
│  └─ uploads/             Uploaded media (served at /uploads)
└─ client/
   └─ src/
      ├─ pages/            student/, admin/, superadmin/, login, landing
      ├─ components/       layouts, nav, BnexusChat, ExamCalculator
      ├─ utils/            portal helpers, calculator expression parser
      ├─ context/          AuthContext
      └─ api.js            axios + WebSocket URL helpers
```

## Security Notes

- HttpOnly-cookie JWT for HTTP; explicit JSON token for WebSocket auth.
- Role-based middleware guards (`requireStudent`, `requireAdmin`, `requireDirector`, `requireSuperAdmin`).
- Chat file upload: extension whitelist, 20 MB cap, magic-byte MIME verification for images, randomized server-side filenames.
- Helmet + CORS (restricted to the local Vite origin).
- BnexusAI content moderation runs on chat/exam messages when Ollama is available.
- `server/.env.example` is committed and must never contain real credentials
  (it previously shipped a live TeleBirr `APP_SECRET` and `PRIVATE_KEY` — those
  should be rotated). Secrets belong in `server/.env`, which is git-ignored.
- Production refuses the public JWT/card dev fallbacks and values under 32
  characters. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) for the recommended
  single-process VPS/Caddy setup, HTTPS cookies, proxy trust, exam-shell gate,
  and backup commands.


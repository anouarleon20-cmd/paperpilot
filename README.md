# Paperpilot

> Your life-admin agent. It reads your paperwork, finds what needs doing, and does the follow-up work once you approve it.

Everyone has a drawer of contracts, bills and letters with deadlines hidden in them: a notice period that has to be given a month before the contract silently renews, a rent increase you can object to within six weeks, a streaming price rise in an email you never opened. Paperpilot reads all of it in Dutch and English and puts the deadlines on a calendar. Its agent then does the boring part, such as drafting the cancellation letter or setting the reminder. **Nothing changes until you click Approve.**

![Home: autopilot suggestions, deadlines and fixed costs](docs/screenshots/home.png)

## Highlights

- **An agent with a human in the loop.** Ask "cancel my gym membership" and watch it plan live: search your documents, read the contract, find the one-month notice period, then *propose* a cancellation letter in Dutch quoting your member number, and a reminder before the deadline. Each write waits for your approval, and the run pauses in the database until you decide, even across restarts.
- **An autopilot.** Every upload is checked for things to act on: a cancel window closing, a payment due, a price rise, an objection deadline. Each one becomes a one-click card on the home screen.
- **Document understanding that shows its proof.** Every extracted amount, date and notice period links to the sentence and page it came from, highlighted in the viewer. Deadlines are derived, not guessed: last day to cancel = end date − notice period, with calendar-month maths ("30 days" and "1 month" are different).
- **Bilingual RAG.** Hybrid BM25 + vector search with an English-Dutch paperwork thesaurus and Dutch compound splitting, so "What is my deductible?" finds *eigen risico* and "energy contract" finds *energiecontract*. Answers cite `[document · page]` chips, and each citation is checked against what the agent actually read.
- **Works offline, and better with Claude.** Without a key, a deterministic planner runs the agent and rules do the extraction. Set `ANTHROPIC_API_KEY` and Claude (`claude-opus-5-5`) takes over planning with strict tool schemas, reads scans and photos, and extracts fields with a JSON schema. Any fact whose quote isn't on the cited page is dropped.
- **Everything a real product needs.** Accounts, a calendar with .ics export, a letters editor with PDF download, data export and account deletion (GDPR), dark mode, a mobile layout, and an activity log of everything the agent did.

| The agent at work (dark mode) | Every fact links to its source |
|---|---|
| ![Agent trace with approval cards](docs/screenshots/assistant.png) | ![Document with highlighted source sentence](docs/screenshots/document.png) |
| ![Price-rise answer with verified citations](docs/screenshots/price-rises.png) | ![Calendar of deadlines](docs/screenshots/calendar.png) |

## Try it

Needs Node 24+. There is nothing to install: TypeScript runs directly on Node, and the app has no runtime dependencies.

```bash
npm run demo     # a fictional year of paperwork: 14 documents in Dutch and English
npm start        # http://localhost:4400
```

Sign in with **demo@paperpilot.app / paperpilot-demo**, or create an account and drop in your own PDFs, Word files, emails (.eml) or photos.

Things to try:
- "Cancel my gym membership", then approve the letter and look under **Letters**
- "Did any of my subscriptions get more expensive?"
- "Ik wil bezwaar maken tegen de aanslag"
- "What's due this month?"
- Click **p.1** next to any fact on a document page

With Claude:

```bash
npm install                     # pulls the optional @anthropic-ai/sdk
ANTHROPIC_API_KEY=sk-ant-... npm start
```

## How the agent works

```mermaid
flowchart LR
  U["You: cancel my gym"] --> R["Runner"]
  R -->|"state"| E{"Engine"}
  E -->|"Claude: tool_use blocks"| R
  E -->|"Planner: next step"| R
  R -->|"read tool"| T[("Tools")]
  T -->|"result"| R
  R -->|"write tool"| A["Approval step<br/>run paused in SQLite"]
  A -->|"you approve or decline"| R
  R -->|"final answer"| V["Citation check"] --> UI["Live trace over SSE"]
```

- **Tools.** There are nine. Read tools run immediately: `search_documents`, `get_document`, `list_deadlines`, `list_subscriptions`, `list_documents` and `calculate_date`. Write tools need approval: `create_reminder`, `draft_letter` and `update_deadline`. Inputs are validated against strict JSON schemas and scoped to the signed-in user.
- **Two engines, one contract.** An engine looks at the run so far and returns either tool calls or a final answer. The Claude engine is a manual tool-use loop rather than the SDK tool runner, because a run can pause for approval and resume in a later HTTP request. The conversation, thinking blocks included, is stored append-only and replayed unchanged. The offline planner recognises intents (cancel, object, price rise, spending, deadlines, remind, Q&A) in either language and decides each step from earlier results.
- **The approval gate.** When an engine calls a write tool, the runner records an approval step and stores the run as `awaiting_approval`. Only after every pending call is approved or declined does it execute the approved ones and hand all results back to the engine. Declined calls come back to the engine as "the user declined", and decisions are final.
- **Citation check.** `[doc N p.P]` must name the user's own document and a page it has, and must point to something a tool actually returned during this run. Unverified citations are struck through in the UI.

## Evaluation

`npm run eval` loads the 14 demo documents into a fresh database, then checks three areas:

| Area | Metric | Result |
|---|---|---|
| Extraction | Field accuracy (type, issuer, monthly cost) | 100% (36/36) |
| Extraction | Deadlines precision / recall / F1 | 100% / 100% / 100% |
| Retrieval | Recall@1 / Recall@3 / MRR (16 questions, 11 cross-language) | 75% / 100% / 0.875 |
| Agent | Tasks completed correctly (8 tasks, all approvals granted) | 8 / 8 |
| Agent | Writes before approval | 0 |
| Agent | Citations verified | 19 / 19 |

CI fails if any of these drop below the thresholds in `eval/run.ts`.

Read these numbers with care:
- I wrote the documents and labels myself, and used this set during development. Two real bugs came out of it: "30 days" notice was being treated as a calendar month, and Dutch-only answers weren't found for English questions. It is a regression suite, not a benchmark. Real-world accuracy on other people's paperwork will be lower, especially for the rules engine.
- Only the offline engines are measured. The Claude path is covered by tests with a fake client, but it has not been evaluated against the live API.

## Security and privacy

- Passwords use scrypt. Session tokens are random and stored only as SHA-256 hashes. Cookies are `HttpOnly` and `SameSite=Lax`. Changing the password signs out every session.
- CSRF: every write must be same-origin and carry an `X-Paperpilot` header, which cross-site forms can't set. Sign-in is rate limited per IP and per email.
- Every query is scoped by `user_id`, and tests cover cross-user access on every document, run and stream route.
- Uploaded originals are stored `0600` per user and served as attachments under a sandboxing CSP. The app's CSP allows no inline scripts or styles.
- IBANs are masked everywhere. Document text is fenced as data in every prompt, and the agent is told to ignore instructions inside documents.
- Users can export everything as JSON, and deleting an account removes all rows and stored files.

## Under the hood

Zero runtime dependencies: `node:sqlite`, `node:http`, `node:zlib`, `node:crypto` and Node's TypeScript stripping. The parts I wrote rather than imported:

- **PDF reader** (`server/docs/pdf.ts`): Flate streams, PDF 1.5 object streams, inherited page resources, ToUnicode CMaps for Identity-H fonts, WinAnsi, kerning-aware text runs. It flags scans.
- **PDF writer**: for letters and the demo documents. **DOCX** via a small zip reader. **Email**: MIME multipart, quoted-printable, base64 and RFC 2047 headers.
- **Bilingual extraction** (`server/extract/`): dates ("5 maart 2027", "March 5, 2027", "05-03-2027"), money ("€ 1.250,00", "1,250.00"), billing periods ("per maand", "/month"), notice periods ("opzegtermijn van één maand"), contract terms, auto-renewal ("stilzwijgend verlengd") and relative deadlines ("binnen zes weken na de dagtekening").
- **Search**: BM25 plus a feature-hashing embedder fused with Reciprocal Rank Fusion, with a Dutch decompounder.
- **iCalendar** export with RFC 5545 escaping and line folding.

```
server/
  agent/    tools, offline planner, Claude engine, runner with approvals, letter templates
  docs/     PDF reader and writer, DOCX/email/text parsing
  extract/  bilingual parsers and document understanding
  search/   tokenizer, embedder, hybrid passage search
  routes/   auth, account, documents, agent (SSE), planning
  ingest.ts autopilot.ts insights.ts ics.ts ai.ts store.ts db.ts
web/src/    the app (TypeScript, no framework): home, documents, assistant, calendar, letters, settings
eval/       questions, agent tasks and the evaluation runner
test/       53 tests across 17 files
```

## Development

```bash
npm test                # 53 tests
npm run eval            # the report above (--check is the CI gate)
npm run typecheck       # needs npm install
npm run demo -- --files examples   # also write the demo documents to examples/
docker compose up
```

## Limitations and next steps

- The rules engine reads documents like the demo ones well. Unusual layouts, tables and scans need Claude.
- Paperpilot never sends anything itself; letters are drafts you send. Sending by email or post (with confirmation tracking) is the obvious next step.
- Next: bank-statement import to match subscriptions against actual payments, push notifications for reminders, and evaluation of the Claude engine on a held-out set.

## License

MIT

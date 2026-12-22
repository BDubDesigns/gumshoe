# Gumshoe

A continuity checker for novelists. Drop in a Word manuscript, correct the character sheets it drafts, then check a chapter or the whole book. It points out:

- facts that clash between chapters
- timeline slips
- people knowing things they were never told
- out-of-character moments
- text left over from an edit
- typos

Every flag quotes both passages, and the author decides: "I'll fix it" or "I meant that." It never rewrites and never scores.

## How it works

1. **Read.** Each chapter becomes a ledger of checkable facts, each tied to its paragraph.
2. **Check.** Chapters are compared with the ledger from the rest of the book and the character sheets.
3. **Verify.** A second pass rereads the real passages and drops weak flags. References to paragraphs that don't exist are thrown out in code.

Edited chapters are the only ones read again.

Checks run on the server, so you can switch apps, lock the phone or close the page. A restart or deploy ends a check that's under way; what's finished is saved, and pressing the button carries on.

## Run it

Needs Node 26.

```sh
npm install
cp .env.example .env   # add your API key and an access code
npm run dev            # http://localhost:3000
```

| Setting             | What it does                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `ANTHROPIC_API_KEY` | Required. Stays on the server.                                                                                                             |
| `ACCESS_CODES`      | Required. `name:code,name:code`, 12+ characters each. One library per name.                                                                |
| `MODEL`             | Default `claude-sonnet-5-6`                                                                                                                |
| `DAILY_CALLS`       | Model calls per person per day. Default 150. The count resets on a restart.                                                                |
| `REPORT_KEY`        | Optional, 24+ characters. Turns on `GET /api/report` for `Authorization: Bearer <key>`: tokens, runs and progress, nothing from the books. |
| `REPORT_BOOK`       | Optional. One name from `ACCESS_CODES`. Lets `REPORT_KEY` also read that person's whole book, and only theirs, at `GET /api/report/book`.  |
| `DATA_DIR`          | Where books are saved. `/data` in Docker.                                                                                                  |

## Deploy on Coolify

Dockerfile build, port 3000, health check off (the image has no curl; `/healthz` is there for outside monitors). Add the two required settings as runtime variables, and a persistent **volume** at `/data`, or saved books disappear on the next deploy.

## Layout

- `public/engine.js`: the checker. No page or model code.
- `public/app.js`: the page.
- `server/jobs.js`: runs a check from start to finish, one at a time per person.
- `server/providers/`: one file per AI provider. Add one there to use another.
- `server/activity.js`: token counts and run results, kept in `DATA_DIR` across deploys.
- `server/library.js`: saved books, one folder per person.

Chapters are sent to the AI provider to be checked. Don't commit manuscripts: `.gitignore` blocks Word files.

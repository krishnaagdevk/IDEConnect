# IDEConnect Agent Eval Harness

Runs the built-in agent on small coding tasks and scores each with a check script. Use it to see
whether a change to the agent, its prompt or its tools makes it better or worse.

Seven tasks in `evals/suite/`, one per category: fix a failing test, add a function with a test,
rename across files, small refactor, add a CLI flag, fix a type error, update a config.

## Running

```bash
npm run eval -- --list

GEMINI_API_KEY=... npm run eval -- --provider gemini --model gemini-2.5-flash
npm run eval -- --provider openai-compatible --base-url http://localhost:11434/v1 --model qwen2.5-coder
```

| Flag | Meaning |
|------|---------|
| `--provider` | `gemini` (default), `claude`, `kimi`, `openai-compatible` |
| `--model`, `--base-url` | Passed to the provider |
| `--filter rename` | Only tasks whose name contains the text |
| `--allow-commands` | Let the agent run any command without asking. **This runs model-chosen commands on your machine**, so use it only in a container or VM |

Keys come from `GEMINI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `MOONSHOT_API_KEY`.
Results are written to `evals/results/`.

Without `--allow-commands`, anything that would prompt is refused. File edits and safe commands run.

## Limits

- VS Code is stubbed, so there are no language diagnostics.
- Seven small tasks show breakage, not fine differences. Run a few times before comparing.

## Adding a task

Create `evals/suite/<name>/` with `task.md`, `check.mjs` (run inside the task copy), `fixture/` and
`solution/`. `npm test` checks that the fixture fails and the solution passes; update the task count
in `src/testing/evalRunner.test.ts`.

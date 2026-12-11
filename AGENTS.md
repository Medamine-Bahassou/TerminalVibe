# Agent Guidelines

Always read and follow [CLAUDE.md](CLAUDE.md) for project layout, design tokens, component patterns, commands, and gotchas.

## Working Discipline

- **Stay strictly scoped**: Make the smallest change that solves the request. Do not alter surrounding layout dimensions, unrelated behavior, or existing code unless asked.
- **Keep verification proportional**:
  - For simple CSS/style changes: edit `workspace.css`, run `node scripts/build-dist.js`, and stop. Do not launch Electron windows or heavy test suites for straightforward styling edits.
  - For JS logic changes: run `node --check <file>` and the targeted unit test(s) for the touched module only.
  - Run `npm test` only when changing shared/core logic or when asked.
- **Remember the two update paths**:
  - Frontend changes (`app.js`, `index.html`, `workspace.css`, `style.css`, `proc-icons.js`): run `node scripts/build-dist.js`.
  - Main-process changes (`electron/*`): note that a full desktop app restart is needed.

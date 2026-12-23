<a id="top"></a>

<div align="center">
  <img src="logo.png" width="96" alt="TerminalVibe logo">
  <h1>TerminalVibe</h1>
  <p><strong>A local-first desktop workspace for terminals, coding agents, and the apps you build.</strong></p>
  <p>
    <a href="https://github.com/Medamine-Bahassou/TerminalVibe/releases">Download</a> ·
    <a href="#features">Features</a> ·
    <a href="#getting-started">Getting started</a> ·
    <a href="https://github.com/Medamine-Bahassou/TerminalVibe/issues">Report a bug or request a feature</a>
  </p>
  <img src="screenshots/workspace.png" alt="A workspace with an agent chat, a live preview of the app, the dev server terminal, and the threads sidebar">
</div>

## Table of contents

- [About the project](#about-the-project)
- [Features](#features)
- [Getting started](#getting-started)
- [Usage](#usage)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [Development](#development)
- [Contributing](#contributing)

## About the project

> This app is built for me as an engineer who wants to use AI agents like Claude Code.
>
> All what you need in T3 Code exists in TerminalVibe, and more.

I wanted to keep an agent conversation, a shell, and the page I'm building in the same window. A project can have its own workspace with a chat, an editor in the terminal, a server log, and a preview. I can switch projects and come back to the layout I left.

**No telemetry in the app.** TerminalVibe is a **local-first app with no cloud backend**. Workspaces, settings, and chat history are stored on your machine. Connected agent CLIs use their own accounts and model providers. Sites you open in browser tabs and GitHub actions use their respective services. The app itself goes online for agent updates, model prices for the cost estimate, the ACP agent registry, and speech models you download.

### Why TerminalVibe

TerminalVibe tries to stay balanced. It gives you enough structure to run several agents and harnesses at once (Claude Code, Codex, Antigravity CLI, OpenCode and others) without burying you in panels, dashboards and modes. You keep a chat, a shell and a preview for each project, you see what each agent is doing, and nothing else gets in the way.

How it compares with similar tools:

| Tool | What it is | Where TerminalVibe differs |
| --- | --- | --- |
| [Orca](https://github.com/stablyai/orca) | Desktop IDE for running agents in parallel git worktrees | Orca packs a lot onto the screen, with worktrees, fan-out prompts, diffs and integrations all visible together, and that can feel overwhelming. TerminalVibe keeps one quiet layout per project and shows extra panels only when you open them. |
| [Rex](https://www.mindstudio.ai/blog/rex-terminal-mitchell-hashimoto/) | Programmable terminal multiplexer with an agent status protocol | Rex is mostly a better tmux: sessions, splits and a CLI. TerminalVibe also gives you an agent chat UI, a built-in browser for previews, Git review and usage limits, so you don't have to put those together yourself. |
| [Herdr](https://github.com/herdrdev/herdr) | Terminal-based workspace manager and multiplexer for coding agents | Herdr lives inside the terminal. TerminalVibe is a desktop app where terminals, chats and browser tabs sit side by side in the same splits. |
| [T3 Code](https://github.com/pingdotgg/t3code) | Minimal GUI front end for coding agents | T3 Code is a chat front end only. TerminalVibe has the same kind of chat plus real terminals, workspaces, split panes and a browser, so the agent and your own tools share one window. |

**Compared with plain tmux**, TerminalVibe adds mouse-friendly splits and tabs, detection of the process or agent running in each tab, finish notifications, inline images, a browser pane and a chat UI for agents. It is still built on regular shells, so your terminal tools keep working the same way.

### Built with

Electron and Chromium for the desktop window and browser tabs, node-pty for shell sessions, and xterm.js for terminal rendering. The interface uses JavaScript, HTML, and CSS.

## Features

### Chat with coding agents

![A finished agent turn with its steps, the reply, and the files it changed](screenshots/chat.png)

- **Choose the agent for each turn.** Use Claude Code, Codex, Antigravity CLI, or OpenCode with your existing CLI login, or add another agent from the ACP registry in **Settings → Providers**. The composer lets you pick the model, reasoning effort, and permission mode. Switch agents in the same thread and TerminalVibe passes along the conversation so far.
- **Follow the work as it happens.** Tool calls and work details expand in place. Answer permission requests and agent questions from the chat, steer or stop a run, queue a follow-up with `Ctrl+Enter`, or schedule one with `Alt+Enter`.
- **Pick up a conversation.** The threads sidebar shows active and settled work across projects. Search the current conversation with `Ctrl+F`, fork it from a reply, or ask something on the side without interrupting the main thread.
- **Send project context.** Attach images and files, quote part of a reply, or drag in another thread. You can also dictate a prompt with an offline speech model.
- **Delegate a subtask.** Supported chats can hand a task to Claude Code, Codex, or OpenCode. Open the subagent row to see its progress and continue the conversation in its own thread.
- **Interact with replies.** Agents can send [OpenUI](https://github.com/thesysdev/openui) forms, pickers, buttons, images, tables, and charts directly in chat, like the chart and release form in the first screenshot. A form button sends your selections back to the agent.

See the [chat guide](docs/chat.md) for session handoff, forks, interactive replies, and storage.

### Review changes and manage projects

![An agent's edit to a component opened as a diff beside the conversation](screenshots/review.png)

- **Review what each turn changed.** Open a turn's files as a diff beside the chat and comment on a line to send it back to the agent. In a Git project, you can undo the latest turn.
- **Work with Git in the thread.** Thread details shows the project folder, branch, and diff against `origin/main`. Switch branches, commit, push, pull, or create a pull request from the panel.
- **Open issues and pull requests.** Browse GitHub activity for repositories associated with your threads. Search by text or label, filter by state, and sort results.
- **Run a project script.** Launch a command from `package.json` or `t3.json` in a workspace terminal. Open the project in VS Code or choose another installed editor from the same panel.

![Open pull requests across two repositories with labels and review status](screenshots/pull-requests.png)

### Track usage and cost

- **Check agent limits.** See the remaining session and weekly quota, reset times, and whether you are ahead of an even pace.
- **See what your tokens would cost.** The Cost and Tokens tabs read the agents' own transcripts on your machine and break them down by model or day. The cost is an estimate at API prices, not a bill.

| Cost by agent and model | Plan limits |
| --- | --- |
| ![Estimated cost over 30 days with a daily chart and a breakdown by token type](screenshots/usage.png) | ![Session and weekly limits for Claude Code and Codex](screenshots/limits.png) |

### Arrange workspaces and terminals

![Neovim, a Git log, and a test run in split panes](screenshots/editor.png)

- **Give each project a layout.** Name, color, pin, and reorder workspaces. Split panes horizontally or vertically and mix terminals, browser tabs, and chats in the same layout. Drag a tab to another pane or workspace, maximize it when you need the screen, or lock it to prevent accidental input.
- **See what's running.** The sidebar identifies processes in each workspace, including agents launched from a shell. **Processes** lists their CPU, memory, and ports, opens a dev server in a browser tab, and can end a process. Get a notification with an optional sound when a command or agent finishes in a tab you aren't viewing.
- **Use your existing terminal tools.** Run shells and terminal editors with searchable scrollback, per-tab zoom, clickable links, Unicode, and inline SIXEL and iTerm2 images, including Yazi previews. Bash and Zsh integration tracks the working directory and prompt boundaries. On Windows, use the shell picker to open a WSL tab.
- **Jump to what you need.** Open the command palette to find actions, tabs, threads, snippets, and browser history. The bundled [orchestration skill](docs/agent-orchestration.md) lets supported agents open and arrange workspace panes.

| Processes | Command palette |
| --- | --- |
| ![Running processes grouped by workspace with CPU, memory, and ports](screenshots/task-manager.png) | ![Command palette listing actions with their shortcuts](screenshots/command-palette.png) |

### Preview and debug in the built-in browser

- **Keep the preview near the code.** Open a browser tab in any split. Use the address bar to search or navigate, or find a site in browser history. Open local PDFs and images in the built-in viewers.
- **Ask the browser.** Press `Ctrl+Space` on a page, or the spark button beside the address, and type what you want: "add the cheapest lamp to my cart", "which story here has the most comments?". It starts within a second or two, shows each step, and you can steer it or stop it with `Esc` at any time. Needs Claude Code.
- **Let an agent test the page.** Chat agents can open your app in a browser tab, click through a flow, read the page and its console errors, and take screenshots while you watch.
- **Point at an element.** Pick an element on the page to copy it as a prompt for your agent.
- **Inspect the page.** Press `F12` to dock DevTools below or beside the page, or open them in their own window.

| Browser history | Docked DevTools |
| --- | --- |
| ![Browser tab with the searchable history panel open](screenshots/history.png) | ![A page above the docked Chromium DevTools](screenshots/devtools.png) |

### Keep secrets and personal details private

- **Hand over a key without pasting it in chat.** When an agent needs a credential, you type it into a masked dialog. The agent gets only the variable name, and TerminalVibe replaces the value in the output of the commands that use it. Secrets stay in memory and are gone when you quit.
- **Share your screen.** Streamer mode blurs email addresses and usernames in terminals and in the app. Click a blurred value to reveal it.

| Secret request | Streamer mode |
| --- | --- |
| ![Dialog asking for a Stripe test key on behalf of an agent](screenshots/secrets.png) | ![Git log with the author's name and email blurred](screenshots/streamer-mode.png) |

### Customize the app and switch profiles

- **Make the terminal yours.** Choose a light, dark, or system color scheme, select a built-in theme, or import a theme or font. Set terminal backgrounds globally, per workspace, or per tab.
- **Set up your workflow.** Pick the default shell, search engine, link behavior, and notification sound. Rebind shortcuts in Settings and see when a key combination conflicts with another action.
- **Keep separate profiles.** Each profile has its own workspaces, chats, and settings. Choose a profile on launch or set a default.

| Appearance settings | Profile picker |
| --- | --- |
| ![Color schemes and built-in themes in Settings](screenshots/appearance.png) | ![Profile picker with a work and a personal profile](screenshots/profiles.png) |

[Back to top](#top)

## Getting started

Download the desktop app from [GitHub Releases](https://github.com/Medamine-Bahassou/TerminalVibe/releases).

| Platform | Packages |
| --- | --- |
| Linux | AppImage, `.deb`, `.rpm` |
| Windows | Installer, portable `.exe` |

To use agent chat, install and sign in to the CLI you plan to use. TerminalVibe uses that CLI and its existing credentials. Open **Settings → Providers** to configure your agent.

## Usage

1. Create a workspace for your project and choose its folder.
2. Open a **Chat** tab, select an agent and model, and send a prompt. The threads sidebar lets you return to the conversation from another workspace.
3. Split the workspace and run your dev server in a terminal. Open the detected port from **Processes** to put the preview beside your chat.
4. Open **Thread details** to inspect changes, run project scripts, or open the project in VS Code.

### Command line

Use the `terminalvibe` executable to open a workspace with a predefined layout or focus one you already have.

```bash
terminalvibe new Dev -t "editor:terminal:nvim ." -s v "web:browser:http://localhost:3000"
terminalvibe create -f workspaces.yaml
terminalvibe list
terminalvibe attach Dev
```

See the [CLI guide](docs/cli.md) for tab specifications, profiles, and YAML layouts.

## Keyboard shortcuts

Change these defaults in **Settings → Shortcuts**.

| Action | Default |
| --- | --- |
| New terminal / close tab | `Ctrl+Shift+T` / `Ctrl+Shift+W` |
| New browser tab | `Ctrl+Shift+B` |
| Split horizontally / vertically | `Ctrl+Shift+D` / `Ctrl+Shift+E` |
| Command palette / tab search | `Ctrl+Shift+K` / `Ctrl+Shift+O` |
| Snippets | `Ctrl+Shift+Y` |
| Find in terminal / chat | `Ctrl+Shift+F` / `Ctrl+F` |
| Focus pane left / down / up / right | `Alt+H` / `Alt+J` / `Alt+K` / `Alt+L` |
| Jump to workspace 1 through 9 | `Alt+1` through `Alt+9` |
| Maximize or restore tab | `Ctrl+Shift+M` |
| Browser DevTools | `F12` |
| Threads sidebar / Processes | `Ctrl+Shift+H` / `Ctrl+Shift+X` |
| Pull requests / issues / usage | `Ctrl+Shift+G` / `Ctrl+Shift+L` / `Ctrl+Shift+U` |
| Dictate a prompt | `Ctrl+Alt+M` |
| Profiles / toggle sidebar | `Ctrl+Shift+P` / `Ctrl+Shift+S` |

## Development

Use Git, npm, and Node.js 22, which matches the release workflow. On Debian or Ubuntu, install `build-essential` and `python3` if `node-pty` needs to compile from source.

```bash
git clone https://github.com/Medamine-Bahassou/TerminalVibe.git
cd TerminalVibe
npm ci
npm run electron:dev
```

| Command | Use |
| --- | --- |
| `npm start` | Run the browser development mode at `http://localhost:6969` |
| `npm test` | Run the core suite |
| `npm run test:chat` | Run chat-specific checks |
| `npm run test:browser` | Check browser pane resizing and snapshots |
| `node scripts/screenshots.js` | Retake the screenshots in this README with demo data (Linux with KWin and ImageMagick) |
| `npm run build:linux` | Package AppImage, Debian, and RPM builds in `release/` |
| `npm run build:win` | Package the Windows installer and portable executable in `release/` |

For the desktop app internals and contribution workflow, see the [architecture notes](ARCHITECTURE.md) and the [feature development guide](docs/adding-a-feature.md).

## Contributing

Open a [GitHub issue](https://github.com/Medamine-Bahassou/TerminalVibe/issues) with steps to reproduce a bug or a description of the workflow you'd like to improve. For a pull request, run `npm test` and `node scripts/build-dist.js` before submitting.

[Back to top](#top)

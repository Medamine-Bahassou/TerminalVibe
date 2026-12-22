# Chat tabs

Any workspace can open a **Chat** tab: the conversation of the coding agents run in that workspace, with a message box to talk to the one still running.

## Opening it

- Right-click a tab bar's **+** → **Chat ›** and pick an agent (only the agent CLIs found on your PATH are listed), or the tab group's **⋯** menu → **Chat**.

Each Chat tab is its own thread (its history, agent, picks and title), and a workspace can hold as many as you like: **Chat ›** in the tab bar menu, **New chat** in the **⋯** menu and the threads sidebar's pen button always open a new one. A Chat tab is named after its first prompt, keeps its own unsent draft and attachments, and can be split, moved and closed like any tab; it comes back after a restart. Two chats side by side show the focused one live and the other as a still picture until you click it.

## Threads sidebar

The titlebar's threads button (at the right) opens the threads sidebar: every workspace chat as a card, newest activity first, split into **Working** (its agent is busy: a spinner and the elapsed time) and **Settled**. A card shows the folder, the time since the last activity, the status, the title (the chat's first prompt), the git branch and the agent's logo; hover it for the full folder, workspace, branch and model. Click a card to open that chat, search to filter, and use the pen button for a new thread (a new workspace with its Chat tab open). The sidebar remembers whether it was open.

## What it shows

Every agent CLI started in one of the workspace's terminal tabs (for example typing `claude` or `codex` in its shell) becomes a session of the workspace's chat. The Chat tab reads the agents' own transcripts and shows your prompts, the replies, tool calls (expand one for the full command) and pasted images. Only **Claude Code**, **Codex** and **OpenCode** (2.x, from its own database) transcripts can be read. Other agents are detected, but their sessions show no history.

Each prompt is a turn. A finished turn folds its steps under **Worked for 16s ›** (click to open): the agent's thinking (**Thought**, open it for the full text), interim replies and tool calls (each opens to its full command). Its final reply stays visible, followed by the files it changed: **2 changed files +12 −3**, one row per file; click a file, or **Open diff** for all of them, to see the diff. The turn in progress shows its steps as they come. Thinking comes from Claude Code's transcript and from Codex's reasoning summaries (when Codex writes one); file changes come from the agents' edit tools (Claude Code's Edit / Write, Codex's apply_patch), not from files changed through shell commands.

- **Ctrl+F** in the Chat tab finds text in the history.
- Hover a message to copy it.

## Thread details

The panel button at the chat's top right (tooltip "Thread details") opens the thread details card inside the chat, like T3 Code's thread panel. It gathers the current chat's folder, git branch and quick action, listening servers and quota windows in one card:

- **Workspace**: the folder (its icon reveals it in Files), **Open in VS Code** (the chevron picks another installed editor), and project scripts from `t3.json` or `package.json` — **Add project script** writes a new one, and a script's chevron lists them all. Clicking a script runs it in a new terminal of the workspace.
- **Version control**: the branch (click to switch), the quick action — **Commit**, **Commit & push**, or **Commit, push & PR** when the branch is ahead of `origin/main` — with a chevron for Push, Pull and Create PR, and **Changes vs origin/main** with `+additions −deletions`. Click Changes for the full diff; clicking the quick action opens a commit message dialog.
- **Servers**: every listening port started from the app, labelled `localhost:<port>` and `Terminal · <process>`. Click to open it in a browser tab (Ctrl/Cmd-click for your own browser); the stop button appears on hover.
- **Usage limits**: **Session** and **Weekly** quota bars for the chat's agent, showing percent left; hovering explains when each resets.

Right-click the card to choose which sections it shows; the choice is remembered. The card stays open while you work and closes on Escape or an outside click. Server and git data refresh whenever you reopen it; quota data is the same cached reading as the sidebar's Usage page.

## Signing in and compacting

**Signing in.** When an agent's error says it is signed out, the error row has a **Sign in** button; `/login` in the message box does the same at any time (also to switch account). Claude Code and Codex sign in from a dialog: `electron/agent-login.js` runs the CLI's own login, which opens your browser, and the dialog takes the code if Claude's page shows one. Other agents open their sign-in in a terminal tab. Afterwards that agent's idle chats restart on their next message, so they use the new login.

**Compacting.** `/compact`, or **Compact context** in the usage meter's card, summarizes the earlier messages (Claude Code, Codex, OpenCode, Antigravity). During a turn it is queued until the turn ends. The chat shows "Compacting context" while it runs, also when the agent compacts by itself, then a "Context compacted" line (not for Antigravity, which reports no such event). For Claude Code and Codex the meter drops at once; for the others at the next reply.

## Sending messages

**Enter** sends, **Shift+Enter** adds a new line. Your message shows and the box clears at once, even while an agent starts. A row at the end of the chat shows what is happening ("Starting Claude Haiku", then "Thinking · 4s") until the agent's turn ends; each finished prompt then shows how long it took ("Worked for 12s"). If the agent cannot start, your text goes back into the box.

Under the box:

- **Model chip** (agent logo, model, effort) opens the model picker: agents at left, a searchable model list in the middle, reasoning effort at right. Claude Code offers Opus, Sonnet, Haiku and Fable (the CLI's aliases for each family's latest model). Codex lists the models from its own cache (`~/.codex/models_cache.json`) with each model's effort levels; the desktop app reads it.
- **Footer**: the folder, the agent (click it to see its terminal), the git branch and the permissions (Ask first, Auto, Accept edits, Plan only, Full access; for Codex: Read only, Workspace write, Full access). The permissions are also at the foot of the picker's reasoning column.

### How the chat talks to the agent

In the desktop app, **Claude Code**, **Codex** and **OpenCode** chats run through the agents' own structured protocols, not a terminal (`electron/chat-sdk.js`). All use your installed CLI and its login:

- Claude Code runs headless: `claude -p --input-format stream-json --output-format stream-json`, with permission prompts answered over stdio (`--permission-prompt-tool stdio`).
- Codex runs `codex app-server` (JSON-RPC over stdio), the interface its IDE extension uses.
- **Antigravity CLI** runs `agy acp`, its [Agent Client Protocol](https://agentclientprotocol.com) server (JSON-RPC over stdio, the protocol editors such as Zed use). Its models (each with Low/Medium/High thinking) and permission modes (Ask first, Auto, Accept edits, Plan only) come from the agent itself; the model list is read once per run from a session opened and closed in the background, and cached. Full access is its `--dangerously-skip-permissions` start flag, so turning it on or off resumes the conversation in a new process.
- **Any ACP agent**: Settings → Providers → **New provider** searches the official [ACP Registry](https://agentclientprotocol.com/get-started/registry) dynamically (no hardcoded list): adding an agent resolves a distribution for your platform (binary, `npx` or `uvx`), installs binaries into `~/.terminalvibe/tools/<id>/<version>/` with SHA-256 verification when provided, and runs it as a generic ACP session. Its models come from the agent itself; Ask first answers its permission requests in the chat, Full access auto-approves them. An agent that isn't in the registry can be added as a **Local ACP command** (its executable and literal arguments).
- **OpenCode** runs a local `opencode serve` and drives it with the official `@opencode-ai/sdk`. Models come from the project's connected providers; the selected one is passed on every turn. Its access modes are Ask first (answer each permission card), Auto and Full access (approve every request), Accept edits (approve file edits only) and Plan only (its read-only plan agent); each takes effect on the next turn. Question prompts arrive as events and show in the answer tray. `/compact` compacts the session and `/name args` runs one of its own commands (markdown in `.opencode/command(s)/` or `~/.config/opencode/command(s)/`, or a `command` entry of `opencode.json`) on the server, which fills in its template; a `$skill` is named to its skill tool. Each model call's tokens and the model's context window feed the chat's context meter, and its edit tools' diffs the changed-files card.

Nothing is typed into or read from a screen. Permission prompts ("Allow Bash?", Codex's "Run this command?", Antigravity's "Allow this command?", OpenCode's "Allow bash?") and the agent's questions (Claude's `AskUserQuestion`, Codex's `requestUserInput`, OpenCode's `question`) arrive as events and show as a card above the message box; your pick goes back over the protocol. **Stop** interrupts the turn. A permission change applies right away: Claude Code switches mode live, Codex, Antigravity and OpenCode take model, effort and permissions on their next turn. There is no trust screen. Claude Code and Codex history is read from their own transcripts; Antigravity's and OpenCode's own history isn't readable, so TerminalVibe records each session's messages, thoughts and tool calls from the protocol in `~/.terminalvibe/acp/<session id>.jsonl`. Antigravity has no mid-turn steering: a message sent while it works runs right after the turn. OpenCode 2.x takes it into the running turn.

Other agents and browser mode still use the terminal under the chat.

Clicking the agent in the footer shows the terminal and resumes the same session in the real CLI (`claude --resume`, `codex resume`, `opencode --session`), to type to it directly. The structured session hands the conversation over first; while it is mid-turn the terminal view waits (stop it or let it finish). The next message from the chat takes the session back. One agent runs in a Chat tab at a time.

What a message does:

- **The running agent matches the picks**: it goes to that agent. An agent you started by hand in the terminal matches by its kind (Claude Code, Codex); a Claude Code or Codex chat takes such a session over as a structured one.
- **Same agent, other picks**: Codex and OpenCode take model, effort and permissions per turn. Claude Code switches permissions live; for another model, effort, Fast or Ultracode its session is resumed with the new flags, so the conversation keeps its context.
- **Nothing running** (the agent exited, or the app restarted): if the chat's latest conversation was with the picked agent, that session is resumed in its own folder, so it remembers everything. Otherwise a new session starts.
- **Another agent**: the current one quits and a new session starts.

A new session in a chat that already has history gets all of it: TerminalVibe writes the conversation so far to `handoff.xml` and adds a short note pointing to it to your first message (the chat hides the note again). An agent never starts from nothing when the chat has history.

For an agent that runs in the terminal, the first run in a folder may ask whether you trust it: the question shows as a card in the chat when it can be read, otherwise the chat shows the agent's terminal. A message is never typed into a tab whose agent has exited.

## Subagents

A subagent shows as a row in the turn: its harness's logo with a status icon (spinning while it works, a check when done, a warning when it failed), its task, its latest step or its report, and how long it took. Several started together share one "Ran 3 subagents" row. Click a row to open the subagent's own thread with every step it took; send a message there to continue with it. A "Subagent of" chip above the message box leads back.

- **Built-in subagents**: Claude Code's Agent tool and OpenCode's task tool. OpenCode 2.x runs its subagents and its background commands as background jobs: their rows stay running after the call returns, the composer's background-tasks bubble lists them (Stop cancels one), and each one's result adds a "Background … finished" line that starts a turn of its own, the agent's answer to it.
- **Any harness**: Claude Code, Codex, OpenCode and Antigravity chats get TerminalVibe's `delegate_task` tool (a small MCP server, `electron/delegate-mcp.js`), so you can ask any of them for a subagent on Codex, Claude Code or OpenCode, with a model ("a codex subagent", "an opencode hy4 subagent"). It runs headless in the chat's folder (`codex exec`, `claude -p`, `opencode run`) and returns its report. Each harness uses its own settings from Settings > Providers. Stop stops it too, and the same task can be delegated any number of times.
- **One way for every agent**: each agent has a subagent tool of its own, so each used to start them differently. All of them now get the same rules (`subagentRules` in `electron/delegate-mcp.js`): use `delegate_task`, on your own harness and the chat's model unless the user names another, and collect background reports before ending the turn. Claude Code gets them as an appended system prompt, Codex as developer instructions (its own agents are turned off: the chat can't show or stop them), OpenCode as an instructions file (2.x also gets the tools directly, not behind its `execute` script tool), ACP agents in the tool's description. Built-in agents stay available for your own agent types and for skills that need them (not in Codex).
- **Running in the background**: one bubble on the message box counts the chat's background subagents, commands and servers, with the oldest one's time. Click it for one row each: the agent's logo, its task, its latest step (a server: its URL), how long it has run, its output and Stop. Click a subagent's name to open its thread. Test: `node scripts/test-background-tray.js [out.png]`.
- **Permissions**: a subagent can't ask, so it gets what the chat allows without asking, at the moment it starts (a change in the chat applies to the next subagent). Full access gives it full access; Plan or Read only makes it read only; Claude Code's other modes ask before the tool runs, then let it edit the workspace; Codex Workspace write and OpenCode or Antigravity Auto / Accept edits let it edit; Ask first in Codex, OpenCode or Antigravity makes it read only.

## HTML in replies

Replies are markdown, and raw HTML in them renders too: text tags (`<b>`, `<kbd>`, `<sub>`, `<br>`…), `<details>`, tables, lists, headings, images, inline `<svg>` and styled `<div>`s, with markdown allowed inside. Entities such as `&nbsp;` work as well. It always looks like the app: inline styles keep their layout, while `mdHtmlLook` turns colors into the theme's tones (error, warning, success, accent, muted), snaps type, spacing and corners to the app's scales, and drops shadows, gradients and fonts. HTML and OpenUI share the markdown components: one code block (`codeBlockHtml`, for fences, `<pre>` and `CodeBlock`), and `<details>`, badges and button links are OpenUI's Accordion, Tag and Button. `mdLite` in `app.js` rebuilds each tag from a list of allowed tags, attributes and CSS properties: scripts, event handlers, ids, classes, positioning and CSS `url()` are dropped, and a tag outside the list (`<script>`, `<form>`, `<your-name>`, JSX) shows as text. Laid-out HTML (a dashboard, a row of cards) has an **Expand** button in its bottom right corner that opens it on its own in a large dialog. Your own messages show exactly as typed, and a fenced `html` block stays code. Test: `node scripts/test-chat-html.js` (pass a `.png` path to render `scripts/html-sample.md`, which uses every supported tag).

## Interactive UI (OpenUI)

Agents can answer with live UI (forms, pickers, buttons, charts, tables, lists, tabs) written in [OpenUI Lang](https://github.com/thesysdev/openui), Thesys's open generative UI language. A fenced block tagged `openui` (or `openui-lang`) holding an OpenUI Lang program (`root = Card([...])`, one `name = Component(args)` per line) renders in place as part of the reply, not as a code block (until the block is complete, it streams in as code). OpenUI's own parser and runtime (`@openuidev/lang-core`, bundled into `vendor/openui.min.js`) parse and evaluate it and keep form state; `openui.js` draws the components in the app's design system instead of OpenUI's React kit. Each block is a standalone UI.

The component library (`openui-lib.mjs`) follows OpenUI's chat library names and argument order: every component of it. Content: `Card`, `CardHeader`, `InlineHeader`, `TextContent` and `MarkDownRenderer` (markdown), `Callout`, `TextCallout`, `Label`, `Image`, `ImageBlock`, `ImageGallery`, `CodeBlock`, `Separator`, `TagBlock`, `Tag` and `Icon` (any Lucide icon by name, from the app's vendored icon font). Data: `Table`/`Col`, `EditableTable` (cells edit in place; **Save changes** sends the edited rows, and your message shows each changed cell) and `EntityList` (name / value rows). Charts: `BarChart`, `LineChart`, `AreaChart`, `HorizontalBarChart` and `RadarChart` with `Series`, `PieChart` (pie or donut, full or half), `RadialChart`, `SingleStackedBarChart` and `ScatterChart` (`ScatterSeries` of `Point`s, an optional size). Forms: `Form`/`FormControl` with `Input`, `TextArea`, `Select`, `DatePicker` (single or range), `Slider`, `CheckBoxGroup`, `RadioGroup`, `SwitchGroup`, `Chips` and `OptionCards`. Then `Button`/`Buttons`, `IconButton`, `ListBlock`/`ListItem`, `FollowUpBlock`/`FollowUpItem`, the card blocks (`SnippetCardBlock`, `OverviewCardBlock`, `ContextCardBlock`, `CompositeCardBlock` and `VisualCardBlock`, built from `Text`, `BoldText`, `IconText`, `ImageText`, `ImageTextLarge` and `MetricIndicator*`; a block with an action makes each card clickable and sends the card's id and title as context), and the layouts `Steps`, `Tabs`, `Accordion`, `SectionBlock` and `Carousel`. Charts draw grouped or stacked bars, lines, areas, radars, rings, scatter plots and pies/donuts (past 8 slices folded into "Other") in a fixed, colorblind-checked palette, with a legend, a hover/arrow-key tooltip and a table view (the rows button). TerminalVibe adds **RecommendationList** (`Recommendation(title, url, imageQuery, description, note)`): numbered rows with a thumbnail, a linked title and a "Best for" note, where the agent writes an `imageQuery` (not a URL) and the app searches for the picture: Wikimedia Commons, then Openverse (official, keyless APIs), then the linked page's preview picture (`og:image`); desktop only. An `Image` without `src` is searched for by its `alt` the same way, and its `src` may be a local file (an absolute path, `~/`, or one relative to the chat's folder; PNG, JPEG, GIF, WebP or SVG).

Buttons run OpenUI actions: `@OpenUrl` opens the link, and `@ToAssistant("message", context?)` (or a button with no action, or a follow-up) sends the agent a message. In a form it first validates the fields' `rules` (required, email, min/max, length, pattern) and then sends the message followed by an `openui-action` block: `{form, values, answers, context}`, where `answers` are the label / shown-value pairs that your message displays instead of the JSON. A submitted form, or one whose turn has passed, locks. While the agent works, that message is queued. The composer's Interactive UI button switches a chat to plain text.

Agents know the format from the start, so a plain request ("give me a form to create a project") is enough: a compact brief (`OPENUI_BRIEF`) is in the instructions of TerminalVibe's MCP server, which every structured chat agent gets, and Codex also receives it as its thread's developer instructions. The server's `openui_guide` tool returns the full reference. The brief carries the everyday components' signatures and names the rest, whose signatures come from the guide (MCP instructions are capped at 4096 characters). Both come from OpenUI's own prompt generator (`library.prompt()`): `scripts/build-openui.js` (run by `build-dist.js`) writes them to `electron/openui-prompt.js`; rerun it after changing `openui-lib.mjs`.

Not supported: OpenUI's `Query`/`Mutation` tool calls, `$state` bindings, edit mode (a later block changing an earlier one), and inline `[n]` citations backed by a Card's `sources`.

Tests: `node scripts/test-openui.js` (it also parses `scripts/openui-sample.txt`, a program that uses the whole library).

## Forking

Hover a reply and click the fork button beside **Copy** to fork the thread from there: a new Chat tab opens beside it ("Fork: <title>", noted "Forked from …" at the top) with the history up to that reply, in the same folder and with the same agent picks. TerminalVibe copies that history into the fork's own thread folder, so deleting the original never breaks it. The fork's first message starts a new session (any agent) that gets the copied history as a handoff; the original thread's sessions are never resumed or changed by it.

## Storage

TerminalVibe keeps a copy of each workspace's chat in `~/.terminalvibe/threads/<workspace id>/` (`history.json`, pasted `images/`), so the history survives deleted transcripts. Closing the workspace removes that folder. The agents' own transcripts (`~/.claude`, `~/.codex`) are kept.

Workspaces saved as threads by older versions load as plain workspaces with their chat.

Tests: `node scripts/test-threads.js`, which is part of `npm test`.

## Dictation

The composer mic (desktop only) writes speech into the draft. Right-click it to switch engines. Local Vosk and Whisper models run offline for every agent.

**Claude Code voice** is offered in Claude chats only. Claude Code has `/voice` only in its interactive UI, so `electron/claude-voice.js` runs a hidden one in tap mode (`--settings`, your own settings files are not changed), in `~/.terminalvibe/voice`. The mic button presses Space to start and stop. The transcript comes back through a `UserPromptSubmit` hook that blocks the prompt, so nothing is sent to a model, and the hidden session's transcript file is deleted. Claude Code sends the audio to Anthropic with its own sign-in (a Claude.ai account, no API key) and uses its `language` setting. The first use asks the user to trust the folder.

Do not call Claude Code's speech service directly or send its `dictate` control request: the first needs the user's Claude.ai token, and the second is reserved for the VS Code extension.

Tests: `node scripts/test-claude-voice.js`.

## Mobile app

The desktop app serves a small LAN API for the phone companion ([TerminalVibe-mobile](../../TerminalVibe-mobile)): `electron/mobile-server.js` on port 7690, every request authorized with the token in `~/.terminalvibe/mobile.json` (created on first launch; `"enabled": false` turns the server off). Each call runs `window.__tvMobile` in the renderer, so the phone lists the same threads and sends, stops, answers questions and changes model, effort and permissions through the chat's own paths (a message from the phone behaves exactly like one typed here). Images served are limited to files under `~/.terminalvibe`.

Tests: `node scripts/test-mobile-server.js`.

<p align="center">
  <img src="assets/icon.png" alt="mdv-second-brain: a Leonardo-style thinking machine" width="240">
</p>

# mdv-second-brain

[![CI](https://github.com/martindavinci/mdv-second-brain/actions/workflows/ci.yml/badge.svg)](https://github.com/martindavinci/mdv-second-brain/actions/workflows/ci.yml)

**Persistent project memory for coding agents, kept as an Obsidian vault.** A Claude Code and Codex plugin: the agent writes it, you read and correct it in Obsidian.

Claude and Codex forget everything when a session ends. This plugin gives them a second brain per workspace that remembers what was done, why, and what was learned: a Kanban board whose cards link to living task and issue notes, a daily note with the state of every session, distilled project knowledge, ideas, decisions and post mortems. It is written by the agent, without you asking, and workspaces never mix.

It is the agent's second brain for software work, not a personal one: it captures what happens in your coding sessions, not what you read or think elsewhere. The task notes are the visible part. The core is distillation (what lasts moves into feature notes, project hubs, `DECISIONS.md`, `MEMORY.md`), bounded recall (only what the agent needs, never the whole vault) and continuity (the next session, or a parallel one, starts from where you are).

- **Zero manual work.** Claude creates the task when work starts, keeps its status current, distils what lasts into the feature and project notes when a piece is done, and commits the vault.
- **Never forgets.** Hooks track what changed in the session; if Claude edited your project but not the vault, it is reminded once before it stops. If a session dies, the next one starts from the last checkpoint.
- **Strict isolation.** A workspace's vault never mentions another workspace.
- **Inert elsewhere.** Outside a workspace the plugin prints nothing and writes nothing until you activate it; the one exception is a folder that holds the vault of a workspace of yours, where a line says how to turn it on.
- **Nothing waits unnoticed.** After each turn the plugin works out, in the background, what waits for you — commits and tags to push, a draft release, a failed CI run, a question a session queued — and the next session opens with one line about it. Other apps can read the same queue as a JSON feed.
- **Parallel sessions stay out of each other's way.** A session claims a shared resource (a build machine, a test device) and every other session sees it; `brain timeline` shows where a session's time went.
- **Small context.** The vault is meant to be read by an agent: short injected context, size budgets, rotation of long logs, and bounded reads (`context`, `show --section`, `search`).

## Requirements

- Claude Code with plugin support, or Codex CLI with plugins and hooks (0.163 or later).
- Node.js ≥ 18 (no dependencies). Without Node the plugin stays inactive (silent in Claude Code; Codex reports the failed hook).
- git (optional): without it the vault is still written, just not committed.

## Install

Claude Code:

```
/plugin marketplace add martindavinci/mdv-second-brain
/plugin install mdv-second-brain@mdv-second-brain
```

Codex:

```
codex plugin marketplace add martindavinci/mdv-second-brain
codex plugin add mdv-second-brain@mdv-second-brain
```

Then start `codex` once: at startup it shows **Hooks need review** — choose **Trust all and continue**. Codex never runs plugin hooks you have not trusted, and asks again when an update changes them. `/hooks` lists the four hooks (SessionStart, UserPromptSubmit, PostToolUse, Stop); all four must be trusted and enabled — to re-enable one, select its event, then the second-brain handler, and toggle it on.

Codex runs the agent's commands in a sandbox, and a plugin cannot widen it: the vault root and the plugin's configuration folder must be writable, otherwise every vault write asks for approval. Add them in `~/.codex/config.toml` (`~` is expanded; `%USERPROFILE%` is not):

```toml
[sandbox_workspace_write]
writable_roots = ["~/Documents/SecondBrain", "~/.config/mdv-second-brain"]
```

or start Codex with `codex --add-dir ~/Documents/SecondBrain --add-dir ~/.config/mdv-second-brain`, or use project mode (`brain init --here`), which keeps everything inside the folder. When activation fails because the sandbox cannot write the configuration (exit 8), the agent lists these ways out; on request, `brain init --config-here` keeps the configuration in the activated folder (`<folder>/.config/mdv-second-brain/`, a copy of the global settings plus the new workspace, excluded from the folder's git repo), found from any subfolder.

On Windows the sandbox runs commands as a separate account, so a vault repo created by Codex belongs to that account, and git refuses it from your own account as "dubious ownership" (and the other way round). The plugin's own git commands trust the configured vault's repo for that command only (`git -c safe.directory=<vault>`); your global git config is never changed. For your own git commands in such a vault, take ownership of it: `takeown /f <vault> /r`.

Both hosts share the same configuration and vaults: a workspace activated in one is active in the other.

## Activate

In the folder you work in, say **"attiva brain per questa chat"** / **"enable the second brain here"**, or run `/brain init` (Claude Code) / `$second-brain init` (Codex). The agent asks one round of questions:

1. what to activate — this folder, the parent folder with all its projects, only this project (project mode, below), or only this chat;
2. which workspace — a new one or an existing one;
3. where the vault lives — the common root, inside the folder, or a custom path;
4. git — its own repo with the identity found in the folder, the global identity, no git, or inside the repo that already contains the vault.

`/brain init --quick` (`$second-brain init --quick` in Codex) uses the defaults without questions. "disattiva brain per questa chat" (`brain detach`) turns it off for the current chat.

A folder full of repos? `/brain bootstrap` gives each git repo directly under the workspace's folders a project hub. The CLI does the facts: a generated `## Repo` section (remotes without credentials, branch, commits, last commit, tag, working tree, manifests), refreshed on every run, and the vault, ignored folders and other workspaces left out. The agent writes the prose, with subagents when there are many repos. Relations come as candidates with their evidence (`x-src` next to `x`, a remote pointing to a sibling folder, `../sibling` in scripts, a shared first commit) and are written only once confirmed; references to sibling folders that no longer exist are reported. Run it again after adding or renaming repos: a renamed folder is recognised by its first commit or remote and proposed as a project rename, applied only after you confirm. `brain status` says when there are repos without a hub.

## Storage layouts

- **One root for everything** (default): `<root>/<workspace>/` for every workspace, with `root` = `~/Documents/SecondBrain` (or `~/SecondBrain`).
- **Custom vault per workspace**: any workspace can keep its vault elsewhere, for example inside the folder it maps (`<folder>/SecondBrain`). A vault inside another git repo gets its own repo and is added to the parent's `.git/info/exclude`, or uses the parent repo (`host` mode).
- **Project mode** (`brain init --here`): no workspaces and nothing outside the folder. Vault, configuration and session state all live in `<folder>/SecondBrain` (configuration in `SecondBrain/.brain/local/`, never committed); the vault gets its own git repo, excluded from the project's. The hooks find it from any subfolder; moving the folder keeps it working; subfolders are not split into projects. Inside a wider workspace the project's own brain wins; a workspace mapped inside the project wins in its folder. Useful with Codex, whose sandbox only lets the agent write inside the folder.

## Configuration

`~/.config/mdv-second-brain/config.json` (override with `MDV_SECOND_BRAIN_CONFIG`). It stays on your machine and is never part of a vault.

```json
{
  "root": "~/Documents/SecondBrain",
  "git": { "mode": "per-workspace" },
  "defaults": { "language": "auto" },
  "stopThresholdMinutes": 20,
  "budgets": { "hub": 4000, "note": 8000, "state": 600, "log": 6000, "memory": 8000, "decisions": 8000, "checkpoint": 600 },
  "archiveAfterDays": 14,
  "dailyInboxDays": 7,
  "updateCheck": true,
  "capturePatterns": ["docs/superpowers/specs/", "docs/superpowers/plans/"],
  "workspaces": {
    "<name>": {
      "paths": ["<folder mapped to this workspace>"],
      "vault": "<optional custom vault path>",
      "language": "<language code>",
      "board": "00_Inbox/Plan.md",
      "attention": { "outputs": [{ "type": "feed", "dir": "<folder a reader app watches>" }], "remoteTtlHours": 6 },
      "notices": { "skipOrphans": ["<vault folder of reports>"], "repos": false },
      "publicBoard": { "title": "<page title>", "skipTags": ["internal"], "lintWords": ["<word that never goes out>"] },
      "git": {
        "mode": "per-workspace",
        "identity": { "name": "<commit name>", "email": "<commit email>" },
        "config": { "include.path": "<relative path to a .gitconfig>" }
      }
    }
  },
  "ignore": ["<folders the plugin must never touch>"],
  "distilTargets": [{ "name": "<name>", "path": "<folder or file>", "when": "<which lessons go there>" }]
}
```

- `stopThresholdMinutes`: at the end of a turn the reminder to update the checkpoint waits this long after the session's last write to the vault; a session that never wrote there is reminded at once.
- `updateCheck`: once a day at most, the background run after a turn asks the plugin's public repo for its tags (`git ls-remote`, nothing about you is sent); when a newer version is out, a session start says so once a day, with the commands to update. `false` never asks. Project mode never asks.
- Sessions with nobody in front of them (`codex exec`, `claude -p`) get no context and leave no state: titles and states of your cards do not go out with a script. `MDV_SECOND_BRAIN=on` in the environment of that command asks for the context, `MDV_SECOND_BRAIN=off` silences the hooks in any session. The CLI works in all of them.
- `notices`: what `health` and `status` leave out (`brain workspace notices <name> --skip-orphans <folder> --repos on|off`).
- `git.mode`: `per-workspace` (one repo per vault), `single` (the root is one repo), `none`, `host` (commit into the repo that contains the vault).
- `git.identity`: the commit identity of that workspace, found at activation — the folder's repo, a `.gitconfig` in the folder or above it, the repos inside it, or the author of the latest commit there; the global identity is never stored. It is passed to each commit (`git -c`), so shared repos never collect identities; in `host` mode a repo with its own identity keeps it.
- `git.config`: local git settings written into the vault's own repo (`per-workspace` only), so commits you make there by hand match. Global git config is never changed.
- `language: auto`: the vault language is fixed from your chat language at activation.
- `paths`: one workspace can span several folders, also on different drives (`brain workspace map <dir> <ws>`); each project is the first subfolder of the mapped folder it sits in, when that subfolder is a repo (`.git`, `.svn`, `.hg`), holds repos, or already has a hub or a folder with notes in `20_Projects/`; a folder with `.obsidian` at its root is a vault, never a project unless it has a hub; any other subfolder (the `src/` or `trunk/` of a workspace that is one repo) is the workspace root, and `task add` says so. A configuration kept in a folder (`--config-here`) is only found from inside that folder, so a workspace spanning folders belongs in the global configuration.
- `attention`: optional. `outputs` lists folders where the attention queue is exported as `brain-<workspace>.json` (format in [`docs/feed-format.md`](docs/feed-format.md)); the folder must exist. `remoteTtlHours`: how often, at most, GitHub and the remotes are asked (default 6).
- `publicBoard`: optional, written by `brain board setup`; while it is there, cards are written for others too (see [The board for others](#the-board-for-others)). Keys: `title`, `lang`, `accent`, `doneMax` (12), `staleDays` (14), `skipColumns` (`Discarded`; `Archive` always), `skipTags` (`internal` always), `lintWords`, `off`.
- `distilTargets`: optional, also inside a workspace; written by `brain distil --target`.
- A folder that is not mapped but holds a known vault gets one line at session start with the command that maps it, also from a repo next to the vault, at most once a week; `ignore` silences it. Never a drive or volume root, the home or its `Documents`.
- A vault that cannot be reached (a drive not connected) gets one line at session start; the hooks then stay silent and the context comes at the first prompt after it is back.
- Only the values that differ from the defaults are saved, so new defaults reach you on update.

## Vault

```
Home.md  AGENTS.md  WORKFLOW.md  TOOLS.md  DECISIONS.md  MEMORY.md
00_Inbox/
  Plan.md  Bugs.md  Features.md  Ideas.md      board, generated indexes, undecided ideas
  Daily/YYYY-MM-DD.md                          one section per session and day
  <project>/                                   only for a project you split off
10_Notes/
  Features/  Tasks/  Issues/                   work without a project
  <note>.md                                    knowledge that spans projects
20_Projects/
  <project>.md                                 hub: what the project is now
  <project>/                                   created once there is something to put in it
    <project> — <Topic>.md                     distilled knowledge
    <project> — Post Mortem YYYY-MM-DD.md
    Features/  Tasks/  Issues/
80_Assets/
90_Archive/                                    mirrors the original paths
secrets.local.md  *.local.md  .brain/          never committed
```

The board has four lanes — ToDo, In Progress, Completed, Discarded — and the board wins: drag a card in Obsidian and the note's status follows. Notes are never deleted; deleting moves them to `90_Archive/`. `AGENTS.md`, `WORKFLOW.md` and `TOOLS.md` are generated once and then belong to you: Claude reads them and follows them.

## The board for others

People without the vault can read the board as a web page. `brain board html` writes it: one static file, nothing loaded from elsewhere, with search, a tag filter, the done column by date and cut to the latest 12, and a "new" mark on the cards changed since the last publication. The CLI never uploads anything: the agent publishes the file with its host's own tool (an artifact in Claude Code, a ChatGPT site in Codex when it has that tool) and, from then on, updates that same page; you decide who can open it. Anywhere else the file is yours to host or send; for Trello, a chat message, Google Sheets or a host of yours the plugin has no code, only notes for the agent ([`places.md`](skills/second-brain/places.md)). The page holds the cards of one project, the folder's or `--project`; `--all` puts every project together.

Once `brain board setup` ran, the cards the CLI adds or moves are written for those readers:

```
- [ ] [[<note>|<title for others>]] — <one line of status> @{YYYY-MM-DD} #tag
```

The detail stays in the note. The date is the last change of lane, for tasks and issues between the four lanes; in a column of your own it stays as you wrote it. Never on the page: cards tagged `#internal` (on the card, under it, or anywhere on its note) and the Kanban archive, the other columns and tags you leave out (`Discarded` by default), lines under a card, `Distil <note>` cards, the name of a note behind its alias, `#area/…` and `#status/…` tags. `#waiting/…`, `#blocked`, `#needs/…`, `#fix` and `#prio/…` have a colour each, or the one you gave them in the board's "Tag colors" in Obsidian. `brain board lint` lists the cards that still hold a commit hash, a path, an email, a word of yours, show the name of a note, or miss the title or the date; a card that looks like it holds a password or a key stops the page from being written. When what others see has changed since the last publication, `brain commit`, the Stop reminder and the session context say so in one line. `brain board setup --off` goes back to plain cards and silence; what must not go out is kept.

## Playbooks

A playbook is a recipe for a family of projects ("a new Android app of the suite", "a Windows desktop app", "a Claude Code plugin"): a note in `10_Notes/` with `type: playbook`. Besides its prose it holds checks, one line each, that only read the project's files:

```
- `backup-rules` — `apps-*/app/src/main/AndroidManifest.xml` has `android:dataExtractionRules=`
- `no-internet` — `apps-*/app/src/main/AndroidManifest.xml` lacks `android.permission.INTERNET`
- `licence` — `LICENSE` exists
```

Each wildcard folder is checked on its own, so a monorepo gets one result per app. A project follows a playbook only when its hub says so (`brain project playbook`); then the session context names the playbook and its failing checks, `brain check` lists them and the agent runs it before a tag. A repo that looks like a family (`applies_when`) but does not follow its playbook gets a suggestion, never a link. Nothing is run and nothing in the project is written.

## Attention

`brain attention` lists what waits for you in the workspace, computed from facts and never from notes:

- commits not pushed to their upstream, `main`/`master` without an upstream, local tags missing on the remote, a working tree left uncommitted for more than three days;
- GitHub draft releases and a failed last CI run of the default branch (through `gh`, when it is installed and logged in);
- failing playbook checks, outgrown hubs, playbook suggestions, items in progress untouched for over 14 days;
- a Claude Code plugin whose repo is in the workspace and released a newer version than the one installed;
- questions an agent queued for you with `brain checkpoint --ask`;
- questions for another group (`brain question add --to`) still to send, with the export command;
- things ready but still off for over 14 days (`brain switch`), and rules nobody checked for over 90 (`brain rule`);
- the vault's own commits, when the oldest one not pushed is more than three days old.

After each turn the Stop hook starts `brain attention --refresh` in the background (detached, silent, at most once every two minutes per workspace) and the result is kept in `.brain/attention.json`; GitHub and the remotes are asked at most every `remoteTtlHours`. The next session starts with one line such as `waiting for the user: 2 to push, 1 draft release, 1 question`, and the agent mentions it once. Each item carries the command to copy (built by the plugin, never run by it). An item keeps its id while it lasts; once solved it leaves the queue, and if it comes back it is new. `brain attention snooze <id>` hides an item until a date; `brain attention done <id>` clears an answered question. Project mode has no queue.

## Commands

`/brain <command>` in Claude Code, `$second-brain <command>` in Codex, or plain language. The CLI is `node scripts/brain.js`.

| Command | What it does |
|---|---|
| `brain help` · `brain <command> [<sub>] --help` | the commands; one command's usage and flags (also `-h`). A flag a command does not take is an error |
| `brain init [<ws>] [--quick] [--here] [--config-here] [--path] [--vault] [--git-mode] [--identity] [--language]` | activate a folder; `--here` = project mode; `--config-here` = configuration kept in the folder; `--plan` prints what the guided questions need |
| `brain attach <ws>` / `brain detach` | turn the brain on or off for the current chat only |
| `brain task add "<Name>" [--project] [--feature] [--status] [--todo "<Note>[#<Heading>]"] [--dry-run]` | new task note + card (same subcommands for `issue`); the title is kept as written, the file name drops what a file cannot hold (`/` → `-`); `--todo` links the note section the card comes from, and `done` ticks its checkbox there |
| `brain task\|issue\|question\|switch add --file <path> [--dry-run]` | many at once, a line each (`- `, `1.` and `[ ]` in front are dropped; headings, empty lines and ticked boxes left out), with fields at the end of a line: `Which field? · topic: data · urgent`. `--dry-run` shows what would be added; cards are added all or none, a question or a switch already there is said and skipped |
| `brain wrap "<card>"` | what a card still misses before you leave it, with the command for each: open boxes, proofs, commits, lines to distil in the reports that name it, hand-offs, the feature note, what comes next; then the questions and switches about it. It writes nothing |
| `brain task list` · `show` · `move` · `block` · `unblock` · `done` · `discard` · `delete --yes` · `sync` | manage tasks and issues; `move`/`done`/`discard` take `--commit <sha>` (repeatable: frontmatter `commits:` + a Log line), `discard` takes `--reason`, `done` takes `--left "<what>"` (repeatable: what is still to prove, an open box in the card that `attention` and `resume` show until it is ticked with `note tick`; the card is not archived before); on a card of a note that is not a task (a spec, a loose note) only the card moves |
| `brain task sync --dry-run [--project <p>]` · `brain task sync --expect <id>` | what the boards would change in the notes, card by card, nothing written; with the id of that preview, the sync runs only if nothing changed since (else exit 7) |
| `brain task stage "<Name>" written\|built\|tested\|live [--proof "<what shows it>"]` | how far the work of a task or issue is proven, apart from its lane; `tested` and `live` need the proof, kept in the Log. Shown by `list`, `show` and the session context; `done` says when the stage is below `tested` |
| `brain task destinations "<Name>" [<component>@<environment> …]` · `brain task stage "<Name>" <stage> --component <c> [--env <e>] [--revision <r>] [--proof "…"]` | a card whose work goes to several places (also `task add --destination`, repeated): each has its own dated proof, a new revision keeps the one before, and none speaks for the others. `list`, `resume`, the context and `recap` show them all; `done` says which are not live |
| `brain note append "<note>" --section <h> --text\|--text-file` · `tick "<note>" "<text>"` · `verify "<note>" "<text>" --proof` · `replace "<note>" --old "<text>" --new "<text>"` | small edits to any note, named by name, title or vault-relative path (a name two notes share must be a path): append to a section (created when missing), tick the one matching checkbox, mark a line ` — verified <date>: <proof>`, replace a text that is there exactly once; CRLF notes stay CRLF, code blocks are skipped (`replace` works in them), generated files, boards, `Home.md`, the archive and `<!-- brain:… -->` sections are refused; `--text-file` reads UTF-8 or UTF-16 with a BOM |
| `brain note status "<task or issue>" "<text>"` | replaces the state of a card's note, in its `Status` section whatever the language of the heading |
| `brain note claim "<note>" --agent <id> [--minutes]` · `release` · `claims` | parallel agents: a claimed note refuses CLI writes from any other `--agent` (exit 9) until released or expired (default 120 minutes, at most a week); the check covers the commands that write one note (`note`, `task`/`issue` moves, `question`), not the vault-wide upkeep of `index`, `commit` and `sync` |
| `brain number take <series> [<n>\|<from>-<to>] --for "<card or what>" [--count <n>]` · `next <series>` · `free <series> <range>` · `list [<series>]` | numbers several sessions share (ids, maps, versions of a protocol), a line per range in a note of `10_Notes/`: without a number it takes the next one, and a number another session has fails with exit 9. A series begins with the numbers already in use; a line written by hand that cannot be read stops the next number of its series, and is shown. Series are of the workspace, not of a project |
| `brain live` · `brain live add <component>@<version> [--commit <sha>] [--cards "<card>"] [--on <place>] [--note]` · `live off <component> [--on <place>]` · `live list` | what is live now: the last version said of each component in each place; a session starts with the ones of its project. Going back to an old version is one more line; `off` when it is not there any more |
| `brain keep-out add "<words>"… [--workspaces]` · `remove` · `list` · `check [<repo>] [--since <ref>] [--all]` | words that must not get out: a client, a project nobody knows yet; whole words in any case (`big corp` finds `BigCorp` and `big-corp` too), `abc*` also at the start of a longer one, `--workspaces` the names of the other workspaces. `brain commit` stops (exit 5) when what it adds has one (a line or a note name its history already has does not count), `question export` too, `board lint` and `brain check` say it. `check` looks at a repo as others would get it: the commits not pushed yet, to the remote of the branch, with messages, authors and file names, the tags that remote does not have (it is asked only when a tag has one of the words), and what is staged or not committed, also for the path of your home folder; exit 5 when something is there. It says what it could not look into (compressed files such as pdf and docx, big binaries), and which commits of other branches or tags it left out (`--all` takes them). The list stays next to the configuration on this machine, never in a vault or a repo |
| `brain claim <resource>… [--until done\|HH:MM\|<n>m\|<n>h] [--note]` · `brain release <resource>… [--force]` · `brain claims` | a resource only one session can use at a time (a build machine, an upload, a test device): every session of the workspace sees who holds it, in its context at start and at the next prompt after a change; another holder's claim fails with exit 9; `until done` ends at release, or after 24 hours; `checkpoint` reminds the holder; `--force` frees another session's claim, only when you say so. Holder: `--agent`, else the session |
| `brain step start "<step>"` · `brain step end` · `brain timeline [--since YYYY-MM-DD\|<n>h] [--all]` | where the time went: named steps of the session (the running one ends when the next starts; one left open for over 12 hours is shown as not ended and not counted), then the timeline with durations, untracked gaps over 5 minutes, the session's checkpoint lines and the steps by share of the time; `--all` for every session. Kept 30 days in `.brain/`, never in git |
| `brain distil "<lesson>" [--text-file]` | writes no lesson: the lines that already say much the same (vault, the repo's `CLAUDE.md`/`AGENTS.md`/skills, the agent's memory of the folder, `~/.claude/CLAUDE.md`) and the destinations that exist, each with the kind of lesson it takes; the ones another agent holds now, and the lessons much the same another session asked about in the last day |
| `brain distil --target <name> --path <folder\|file> [--when "<which lessons>"] [--all]` · `--target <name> --forget` · `--target` | destinations of yours, for example the source of a plugin or a folder of skills: for this workspace, or for every one with `--all`; also searched for duplicates. An installed plugin copy is refused; `--target` alone lists them |
| `brain task\|issue take "<name>" [--force]` · `brain sessions [--all]` | the card is this session's: it moves to in progress, the others see it at their start and cannot take it (exit 9) while this session gives signs of life (24 hours); `sessions` lists each session that did something, with the cards it took or wrote, since when, and its last sign of life, and counts the others (`--all` lists them too) |
| `brain resume "<card>" [--project] [--max-chars]` | one card to go back to: its state, the first open box, the last proof, who holds it, and only the hand-offs and checkpoint lines that link it; what is missing is said. It does not take the card |
| `brain hand-off add "<title>" --text "…" [--to]` · `list [--all]` · `done "<name>" --answer "…"` | work left to another session: a note in `Hand-offs/`, named at the start of the other sessions until one answers; archived two weeks after the answer |
| `brain hand-off accept "<name>" [--task "<card>"] [--force]` · `release "<name>"` | one session does it and the others see which (exit 9 for them, until it is silent for 24 hours); with `--task` the card is taken too, both or neither. `release` opens it again and keeps its history |
| `brain report add "<title>" --text "…" [--distil "<lesson> → <destination>"]…` · `list [--undistilled]` · `mark "<name>" ["<line>"]` | what a session did or found, in `Reports/`, with the lines still to distil (what follows `→` or `->` is a destination when it is a link, a file, a note of the vault or one of your `distil --target`); `brain distil --reports` puts the open lines of all reports together by destination, with the sentence its destination already has much the same, and which reports can be closed |
| `brain switch add "<what>" [--decides] [--placeholder]` · `list` · `done <n>` | what is ready but still off, and values that are only placeholders: in the attention queue after 14 days; `brain check` counts the placeholders before a release |
| `brain rule add "<rule>" [--check "<how>"]` · `list [--due]` · `verify <n> --proof "…"` · `done <n>` | what must stay true and how to see it; the ones nobody checked for 90 days come back in the attention queue. The brain never runs what a rule says to check |
| `brain graph setup --reader "<command>"` · `build` · `why "<node>"` · `path` · `holes` · `diff [<commit>]` · `near` · `page` | the dependency graph of a project, printed as JSON by a command of its own ([format](docs/graph-format.md)): what a node comes from and what asks for it, what can never be reached or is of no use, what changed since a build or a commit; `task add --touches`, `rule add --link` and `question add --about` tie notes to it. Only `build` runs the command, and it is set in your configuration, never in a note; `impact "<node>" [--depth <n>]` lists what to check when a node changes |
| `brain note add "<title>" --template <name>` | a note from a template of the vault (the folder set in Obsidian's Templates plugin, else `80_Assets/Templates`); `task`, `issue`, `report` and `hand-off add` take `--template` too |
| `brain launcher [<folder>] [--remove]` | a short `brain` command in a folder of your PATH: it runs the newest installed version of the plugin, with the session of the agent that calls it, so it does not expire with an update |
| `brain audit [--project] [--days] [--max]` | status notes with ❌ 🟡 ❓ or open TODOs, oldest first, with the commits that name them since and the merged branches they mention |
| `brain question add "<text>" --to <group> [--topic] [--urgent]` · `list [--all] [--match <text>] [--older <days>]` · `export --to <group> [--out <file\|folder/>] [--top <n>]` · `import <file> --to <group> [--dry-run]` · `done <n or text> --to <group> [--answer] [--status]` | questions for another team or person, one note per group in `10_Notes/`; `export` prints the open ones as markdown to send, without vault links, each with an `Answer:` line, and a folder gets a new dated file each time; `--top <n>` only the ones to ask first: urgent, about something in `brain switch`, then the oldest; `import` reads a filled export back (answered, still open, not matched, or of which project when the file does not say); `done --status answered\|superseded\|changes-released` closes a question or changes the status of a closed one |
| `brain feature add "<Name>"` · `brain project add <p>` · `brain postmortem add "<title>"` | create notes from the templates |
| `brain board setup [--title] [--lang] [--accent] [--done-max] [--stale-days] [--skip-column]… [--skip-tag]… [--lint-word]… [--off]` | cards written for people without the vault, and what never goes out |
| `brain board html [--project <p>\|--all] [--title] [--out <file>]` · `lint` · `published --slug <s> --version <v> [--target <name>] [--url]` · `published --forget` | the board as one static page; what to fix before publishing it; where it was published (one address per target: `artifact`, `site`, a name of yours), so that a later session updates the same page |
| `brain board diff [--project <p>\|--all] [--target <name>]` | what the readers of a published page would see change: new, moved and changed cards, and how many are no longer there (never which). Writes nothing |
| `brain idea add` · `list` · `promote <id> --to "<Name>"` · `discard <id>` | ideas |
| `brain context` · `brain show "<Name>" [--section <heading>] [--max-chars]` · `brain search "<text>"` | bounded reads; `search --explain` says why each note is a result and which command shows that section |
| `brain project list` · `split <p>` · `merge <p>` | give a project its own board and indexes, or fold it back |
| `brain bootstrap [--dry-run]` | a hub for every git repo under the workspace's folders, `## Repo` refreshed on each run; git worktrees left out (they are their main repo's project); renames, relation candidates, broken sibling references and decision-shaped commits ("switch to", "replace X with Y", "in favour of"…) reported; a decision is written to `DECISIONS.md` only once you confirm it |
| `brain plugins [<id>…] [--dry-run]` | install and enable Obsidian community plugins in the vault: Dataview, Kanban and Homepage (opens `Home.md`) by default, or the ids given; each from the release its repo's `manifest.json` names, as Obsidian does. Installed plugins and your `community-plugins.json` entries and `data.json` settings are kept |
| `brain health [--fix] [--days <n>]` | check the vault: broken `[[links]]` (with the note they most likely mean), orphan notes, items in progress untouched for over 14 days, task, issue, feature and hub notes without frontmatter, duplicate note names, empty folders, hubs the repo has outgrown (a new tag or over 20 commits since the hub's own text last changed), failing playbook checks, repos that match a playbook they do not follow, broken check lines, the hooks' errors of the last 14 days (grouped; the ones that name another workspace are only counted); `--fix` repoints only links with exactly one certain match (same name but for case, accents, separators or characters a note name cannot hold, keeping the text they showed) and removes empty folders |
| `brain health --visibility [--json]` | do the context, search, indexes, boards, the public board and git agree on which notes may be seen: counts and reasons, never a name; what could not be looked at is said. Writes nothing |
| `brain recap [--week\|--month] [--by-session] [--date YYYY-MM-DD] [--project <p>] [--max-chars]` | what happened in a day (default), week (Monday to Sunday) or month: tasks and issues closed in it, archived ones too, the work still open (in progress, then blocked) and each session's state and log from the dailies; `--project` keeps one project and leaves the sessions out; `--by-session` says who did what (states, log, cards, reports and hand-offs of each session); `--since <YYYY-MM-DD\|tag\|sha>` covers from then to today and adds the project repo's commits (merges left out) and the vault notes changed; `--audience "<who>"` adds a line on how to write it for them |
| `brain project rename <old> <new> [--dry-run]` | move the hub, folder, topic notes, split board, archive and the dependency graph (settings and builds); rewrite links, also the ones with a path, `project:` fields, idea headings, and the project of questions, switches and rules |
| `brain project relate <a> --depends-on\|--used-by\|--source-of\|--built-from\|--related <b> [--remove]` | a relation written in both hubs (`used_by` is the other side of `depends_on`, `built_from` of `source_of`) |
| `brain project playbook <p> "<playbook>" [--remove]` · `brain project waive <p> <id\|id@folder\|"[[Playbook]]"> [--remove]` | the hub follows a playbook; an intentional difference is waived (a check, a check in one folder, or the whole playbook) |
| `brain check [<project>]` | the checks of the playbooks a project follows: each failing check with the folders it fails in; playbooks whose `applies_when` matches a repo that does not follow them are suggested; the rules tied to a graph connection that is gone. What it could not look at is listed as not checked (`complete: false` and `unchecked` with `--json`). Run inside a repo, it also counts the words of `brain keep-out` in what is not pushed yet |
| `brain secret set` · `get` · `list` | values in `secrets.local.md`, referenced as `{{secret:KEY}}` |
| `brain workspace add` · `list` · `map` · `ignore` · `attention <ws> [--feed-dir <folder>] [--remote-ttl <hours>] [--no-feed]` | edit the config; `attention` sets where the attention feed is written and how often its GitHub part runs |
| `brain checkpoint --status … --next … --open … --log …` | update this session's section of the daily (safe with parallel sessions; any one field is enough; a value left out, or text outside a flag, saves nothing); `--ask "<question>"` queues a question for the user in the attention queue. `--facts "<text>"` or `--facts-file <path>` keeps what this session must still know after a compaction (at most 1500 characters, `none` clears; in `.brain/`, never in git); `--facts "<topic>=<text>"`, repeatable, changes only that topic (`<topic>=none` clears it), a text without a topic replaces only what has none; a file (`--facts-file`) replaces all of them: it comes back with the session's own checkpoint after a compaction or a resume. The Stop hook asks for a checkpoint once per batch of writes, files changed by shell commands included (Claude Code). It answers with the fields it saved; `--receipt` reads them back |
| `brain attention [--refresh] [--remote] [--for user\|agent] [--json]` | what waits for you, from the cache; `--refresh` computes it again, `--remote` also asks GitHub and the remotes now; `--json` prints the feed object; `--new-since <YYYY-MM-DD>` only what appeared from that day on; `--for user` what you decide or do, `--for agent` what an agent can go on with by itself (proofs left, stalled cards, rules to check, failing checks, outgrown hubs) |
| `brain attention snooze <id> [--until YYYY-MM-DD]` · `brain attention done <id>` | hide an item until a date (tomorrow by default); clear a question once answered |
| `brain commit -m "<msg>" [<note or path> …] [--all]` | the work of this session, and what no session claims (a note you wrote in Obsidian); what only other sessions wrote in the last day stays out and is listed with its session. A file more than one session wrote, such as the board or the daily, goes in with the first commit. With notes or paths, only those; `--all` (or no session) takes everything. It answers with the sha and how many files went in and stayed out. Lines that may hold a secret but are not certain are named after the commit. `--dry-run` lists every file with the reason it would go in or stay out, and what the upkeep would do |
| `brain index` · `brain commit` · `brain status` | archive, rebuild indexes, add one `Distil <note>` card per note over its size budget (closed once it is back within budget), move old-layout hubs to `20_Projects/<project>.md`, prune old session state, commit the vault; status also counts repos without a hub and names the plugins the vault needs that are missing. `index --plan` counts what would be archived, by kind, and names what does not add up; `status --explain` why this vault was chosen |
| `brain adopt <path> --as <ws> [--apply] [--language]` | adopt an existing vault in place: dry run first, files moved (never copied or deleted), path links rewritten, a `TASKS.md` checklist turned into cards |

## Privacy

- Nothing personal ships with the plugin: no paths, names or identities. Your configuration lives in `~/.config/mdv-second-brain/`.
- Secrets go only in `secrets.local.md`; other `*.local.md` files hold private prose: they get no card, and no index, log archive or list is made from them. Both are gitignored, and every commit is scanned for keys and passwords first (in a code file, a line that only reads one, `password = load(x)`, passes).
- Words you keep out (`brain keep-out`) are listed only on this machine, next to the configuration; `brain commit` does not let them into the vault's history.
- A note stays the same file when it is rewritten (creation date, rights, name): its new text is kept in `.brain/redo` until it is written, so a command killed half way does not leave a cut note: the next one that writes finishes it. If the note was changed since, it is left alone, and the text goes to `.brain/lost` for a month, which is said once.
- The plugin never pushes.
- The public board page is only written to disk (`.brain/` in the vault, never in git, unless you give `--out`); publishing it is an explicit step of the agent or yours.
- The attention queue reads your repos with git and, at most every `remoteTtlHours`, asks your remotes for their tags (`git ls-remote`) and GitHub for draft releases and CI runs (`gh`, with your login). It sends nothing about the vault, and its cache and feed stay on your machine.
- At the end of a turn in Claude Code it reads the end of the session's transcript on your disk, only for the shell commands of that turn, to know whether and in which repos to ask git what changed. Nothing of it is kept or sent.
- At session start in Claude Code it reads `~/.claude/settings.json`, the project's `.claude/settings*.json` and the `hooks/hooks.json` of installed plugins, only to notice other vault tooling (Obsidian, vault or second-brain hooks) that also injects a manual; it then tells the model that the vault's own rules govern. It changes nothing there and sends nothing anywhere.

## Development

The tests run with `npm test` and need no dependencies. GitHub Actions runs them on each push to `main`.

## License

[MIT](LICENSE)

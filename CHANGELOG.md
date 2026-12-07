# Changelog

## 0.12.0 — 2026-12-07

- **Claims on shared resources**: `brain claim <resource> [--until done|HH:MM|<n>m|<n>h] [--note "<why>"]`, `brain release <resource> [--force]`, `brain claims` (resources and notes). One holder at a time — `--agent`, else the session — for a build machine, an upload or a test device, kept in `.brain/resources.json` (never in git). Every session of the workspace sees the claims of the others in its context at start and in one line at the next prompt after they change; claiming one held by another fails with exit 9 and says who holds it since when and why. `until done` ends at release or 24 hours after the holder last claimed it; `checkpoint` reminds the holder of what it holds; `--force` frees another session's claim.
- **The life of a question for another group**: a closed question is answered, `superseded` or `changes-released` (`brain question done "<text>" --to <group> --status …`, also on a closed one to change its status or answer); `question list --all` shows them with their status. `question export --out <folder>/` writes a new dated file with only the open questions each time, every question followed by an `Answer:` line (`Risposta:` in Italian); `brain question import <file> --to <group> [--dry-run]` reads the filled file back, closes the answered questions and lists the ones still open and those not matched; an answer may hold a numbered list or a `#` without breaking the reading, and the same question asked for two projects is matched under its project heading. A question's text never holds the line's own markers (` · answer: ` becomes ` - answer: `), so it always reads back whole.
- **Where the time went**: `brain step start "<step>"` (ends the running one) and `brain step end`; `brain timeline [--since YYYY-MM-DD|<n>h] [--all]` lists the steps with durations, untracked gaps over five minutes and the session's checkpoint lines, then the steps by share of the time. A step begun before `--since` counts from it; one still running after 12 hours (a session that ended without `step end`) shows as not ended and is not counted. Kept 30 days in `.brain/steps.json`.
- **Where a lesson goes**: `brain distil "<lesson>"` (or `--text-file`, one per line) prints the lines that already say much the same and the destinations that exist for the folder — the repo's `CLAUDE.md`, `AGENTS.md` and skills, the agent's memory of the folder, the vault's hub, `DECISIONS.md` and `MEMORY.md`, this machine's `~/.claude/CLAUDE.md` — each with the kind of lesson it takes. It writes nothing.
- **Recap since a point, for an audience**: `brain recap --since <YYYY-MM-DD|tag|sha>` covers from then to today, with the subjects of the project repo's commits (merges left out) and the vault notes changed; `--audience "<who>"` adds a line on how to write it for them (what they notice, what comes next, what is needed from them).
- The skill and the vault's WORKFLOW (new vaults) name the new commands; the attention item for questions to send says how the answers come back.

## 0.11.0 — 2026-12-06

- **Small edits without scripts**: `brain note append "<note>" --section <heading> --text …` (or `--text-file`) adds to a section and creates it when missing; `brain note tick "<note>" "<text>"` ticks the one open checkbox containing the text (none or several: exit 2 with the open ones listed); `brain note verify "<note>" "<text>" --proof "<proof>"` marks a line ` — verified <date>: <proof>` (Italian: `verificato il`), inside a table row's last cell. They never remove or reorder a line, keep a CRLF note CRLF, skip code blocks, and refuse generated files, boards, `Home.md`, the archive and `<!-- brain:… -->` sections; a name two notes share is refused with their paths (give the vault-relative path). `--text-file` reads UTF-8 (BOM dropped) or UTF-16 with a BOM, as Windows PowerShell writes it.
- **Cards remember their commits and reasons**: `task|issue move|done|discard --commit <sha>` (repeatable) adds the shas to frontmatter `commits:` and a Log line; `discard --reason "<why>"` writes the reason in the Log.
- **Cards linked to a note's TODO**: `task add "<Name>" --todo "<Note>[#<Heading>]"` keeps `todo: [[Note#Heading]]` (heading default `TODO`); `done` ticks the matching checkbox there, or prints the section's open checkboxes and the `brain note tick` command when there is no single match. `discard` never ticks.
- **Any card on a board moves**: `task|issue move|done|discard` on a note that is not a task or issue (a spec, a loose note) moves its card between lanes, on every board that holds it and also when the card links the note by path; the note keeps its frontmatter, except a `status:` it already has (never on features and hubs). `--commit` and `--reason` are refused there.
- **Oversize notes become cards**: `brain index` and `brain commit` add one `Distil <note>` card (`Distilla` in Italian vaults) per hub, project note, feature, `MEMORY.md` or `DECISIONS.md` over its budget, once; the card is closed when the note is back within budget and reopened if it grows again, and a discarded one stays discarded, also once archived. Cards know their note by its path, so same-named notes in two projects get one card each, and a name already taken by a note of yours gets ` (card)`. `brain commit` prints the cards it added. The session context says it in one line that names the notes; an oversize Status section of a card still gets its own line.
- **`brain audit`**: status notes with ❌ 🟡 ❓ or open checkboxes (not tasks, issues or dailies), oldest first, with the commits of the project's repo that name the note since it last changed and the branches it mentions that are already merged. Read-only; `--project`, `--days`, `--max`.
- **Questions for other people**: `brain question add "<text>" --to <group>` collects questions for a team or a person in one note per group (`10_Notes/Questions — <group>.md`); `question list`, `question done "<text>" --to <group> [--answer]` and `question export --to <group> [--out <file>]`, which prints markdown to send, grouped by project and without vault links. `brain attention` lists each group with open questions (`2 questions for QA`) with the export command to copy, until they are answered. A line reads `- [ ] <date> — <question> · project: <p>`, answered `- [x] … · answer: <a>`, so parentheses and arrows in a question stay part of it.
- **`recap --project <p>`**: that project's closed items and its open work, without the sessions; every recap now lists the work still open (in progress, then blocked).
- **Agents in parallel**: `brain note claim "<note>" --agent <id> [--minutes]`, `note release`, `note claims`. While a note is claimed, CLI writes to it from any other `--agent` (default `main`) fail with exit 9 (agent ids ignore case); claims expire (default 120 minutes, at most a week) and live in `.brain/`, never in git. The check covers the commands that write one note (`note`, task and issue moves, `question`), not the vault-wide upkeep of `index`, `commit` and `sync`. The skill gives each subagent its own `--agent`.
- **Fewer reminders**: the Stop hook asks for a checkpoint once per batch of vault writes, not again in a later turn with nothing new, and says one field is enough. The last session's checkpoint in the session context carries its date and age (`2026-12-01, 5 days ago — not the current state`).
- **Questions that cannot wait**: the skill and the session context still queue questions for the end, except one that blocks the work or risks someone's work, which the agent asks right away.

## 0.10.0 — 2026-12-06

- **Planned work becomes cards**: the skill, the vault's WORKFLOW and the session context tell the agent to turn every item the user plans, lists or asks for later into a task card right away, not only a line in a note or the checkpoint. At the end of a task it runs `brain attention` and puts open questions in the reply's last lines; its one line about the brain may say what changed (`brain: +3 cards, daily 2026-12-03`); a post mortem is always a new `brain postmortem add`, never appended to an older one. Existing vaults keep their WORKFLOW.md.
- **One daily per day**: every checkpoint writes to today's daily, also in a session resumed or compacted days after it started; the session's first section of a new day starts with `- continued from [[<previous day>]]`. The session-start context and the Stop reminder name today's file.
- **`--help` everywhere**: `brain help` lists the commands, `brain <command> [<sub>] --help` (or `-h`) prints its usage and flags and runs nothing; a group without a known subcommand (`brain task`) lists its subcommands. A flag the command does not take is now an error (exit 2) instead of being ignored, so `task add "x" --help` no longer creates a card "x".
- **`task|issue|feature add --dry-run`**: prints where the note would go (project or workspace root) and its file name, writes nothing.
- **Titles kept**: a title keeps its `:` and `/`; only the file name drops what a file or a link cannot hold, and a `/` becomes `-` instead of disappearing. The note's heading and `title:` hold the original, the card shows it as `[[file name|title]]` (a title with `[`, `]` or `|` shows the file name only), and `add` prints `name: … (title kept: …)`. Notes made before are still found by their original title, and adding the same title again is still `name taken`.
- **Routing**: the cwd's first folder is a project only when it is a repo (`.git`, `.svn`, `.hg`), holds repos, or already has a hub or a folder with notes in `20_Projects/` (a folder emptied by archiving its cards does not count). Any other folder (the `src/` or `trunk/` of a workspace that is one repo) no longer becomes a project of its own: cards go to the workspace root and `add` prints a line suggesting `--project`. A folder with `.obsidian` at its root is an Obsidian vault: it is never a project, and `brain bootstrap` and the attention queue skip it, unless it already has a hub. Workspaces whose folders are repos behave as before.

## 0.9.1 — 2026-11-23

- The attention feed: every item except a question carries its own "Snooze until tomorrow" command to copy, so an app reading the feed can offer it without knowing the tool behind it.

## 0.9.0 — 2026-11-22

- **`brain workspace attention <ws> [--feed-dir <folder>] [--remote-ttl <hours>] [--no-feed]`**: where the attention feed of a workspace is written (a folder you made; the plugin never creates it) and how often its GitHub part runs; with no option, what is set now.
- **`brain attention`**: what waits for you in the workspace — commits not pushed (and `main`/`master` without an upstream), tags missing on the remote, a working tree uncommitted for more than three days, GitHub draft releases and a failed last CI run of the default branch (through `gh`), failing playbook checks, outgrown hubs, playbook suggestions, items in progress untouched for over 14 days, a Claude Code plugin installed behind the version its repo released, questions queued by agent sessions, and the vault's own commits not pushed for more than three days. Every command in it is built from facts, to copy; nothing is run. Ignored repos are left out; project mode has no queue.
- The Stop hook refreshes the queue in the background after each turn (detached and silent, at most once every two minutes per workspace) into `.brain/attention.json`; GitHub and the remotes are asked at most every 6 hours (`remoteTtlHours`), and when `gh` is missing or logged out the rest still works and the queue says so. The session-start context gets one line from that file (`waiting for the user: 2 to push, 1 draft release, 1 question`), without counting what the current project's lines already say; the skill mentions it once in the first reply.
- Items keep their id while they last; one that is solved and comes back later is new. `brain attention snooze <id> [--until YYYY-MM-DD]` hides an item; `brain checkpoint --ask "<question>"` queues a question for the end and `brain attention done <id>` clears it once answered.
- **Attention feed**: `workspaces.<name>.attention.outputs` writes the queue to `<folder>/brain-<workspace>.json` for other apps (format v1 in `docs/feed-format.md`), whole and only when it changed; a folder that is missing is logged once.

## 0.8.0 — 2026-11-22

- **Playbooks that remind**: a playbook note (`type: playbook` in `10_Notes/`) holds check lines — `` - `id` — `glob` has|lacks|exists `text or /regex/` `` — that only read the project's files; each wildcard folder is checked on its own, so a monorepo gets one result per app. A hub follows a playbook with `brain project playbook`, and waives an intentional difference with `brain project waive` (a check, a check in one folder, or the whole playbook). The session context and `brain context` name the playbooks of the current project and its failing checks in one line; `brain check` lists them; `brain health` adds failing checks, broken check lines and repos that match a playbook's `applies_when` without following it; `brain bootstrap` reports the same suggestions for the hubs it creates. A suggestion is never applied on its own. The skill runs `brain check` before a tag or release and turns a fix that holds for a whole family into a check line.
- New vaults: WORKFLOW rows for runbooks and playbooks, and the check-line format in TOOLS.md. Existing vaults keep their files.
- Fix: the folder configuration search compares folders by real path, so from an 8.3 short name, a junction or a symlink of the home folder the global configuration is no longer taken for a folder's own (a test run through such a path wrote its workspaces into the real configuration).

## 0.7.1 — 2026-11-22

- Fix: the identity proposed at init no longer takes the global `~/.gitconfig` for a folder's own when the folder is reached through another form of the home path (a Windows 8.3 short name such as `RUNNER~1`, a junction or a symlink): the search for a `.gitconfig` now stops at the home folder compared as real paths.
- Tests: the ownership tests keep git's global and system configuration out, so a `safe.directory=*` there (the macOS CI runner has one) no longer makes git trust every repo.

## 0.7.0 — 2026-11-22

- **Stale hubs**: a hub is flagged when its repo got a new tag or more than 20 commits since the hub's own text last changed (generated sections and frontmatter do not count). The session-start context and `brain context` name it for the current project only, with what changed and what to do; `brain health` lists every project's. `brain index` and `brain commit` keep a hash of each hub's text and the repo's HEAD when it last changed in `.brain/hubs.json`; a hub never tracked starts from the repo as it was on its `updated` day. Repos are only read; the agent decides what to rewrite.

## 0.6.0 — 2026-11-22

- Fix: a vault inside a parent repo reached through a different form of its path (a Windows 8.3 short name such as `RUNNER~1`, a junction or symlink, macOS `/var` for `/private/var`) is excluded from that repo again, and host mode commits there again. git prints the canonical root; the plugin now keeps the form it was given, so relative paths no longer walk out of the repo.
- CI runs the tests on Linux, Windows and macOS with Node 18 (the minimum in `engines`) and 24.
- `brain search` finds a note whose words sit on different lines (until now every word had to be on one line, heading or name). Such notes come after every note with the words on one line, shown by the line holding most of them; boards and idea lists are left out of this, since their lines are unrelated items. Accents no longer matter: `perche` finds "perché".

## 0.5.1 — 2026-11-22

- Skill and README: how to add a second folder (another drive, a second projects root) to an existing workspace, and how to move a workspace from a folder configuration (`--config-here`) to the global one, which is the only one seen from every mapped folder.

## 0.5.0 — 2026-10-30

- Claude Code: when another plugin or settings hook named for Obsidian, a vault or a second brain also injects context at session start, the injected context names it and says that the vault's `AGENTS.md`, `WORKFLOW.md` and `TOOLS.md` govern every write. Disabled plugins and plugins installed for another project are left out; nothing is changed. Inspired by `vault_plugin_scan.py` of obsidian-second-brain.
- **`brain recap [--week|--month] [--date YYYY-MM-DD]`**: what happened in a day (default), week or month — the tasks and issues closed in it (archived ones too) and, day by day, each session's state and log from the dailies, archived dailies included; log lines go first when the text is over budget. Inspired by `/obsidian-recap` of obsidian-second-brain.
- `brain bootstrap` proposes decisions made in code: the last 200 commits of each repo whose subject says a direction was taken ("switch … to", "replace … with", "migrate … to", "in favour of", "deprecate", "BREAKING CHANGE", and the Italian forms), routine commits (docs, test, chore, style) and subjects over 120 characters (a summary of many changes) left out. The agent writes the ones you confirm to `DECISIONS.md` with the commit hash, which keeps them from being proposed again. Inspired by `mine_commit_decisions.py` of obsidian-second-brain.
- **`brain health [--fix] [--days <n>]`**: broken `[[links]]` (links to archived notes and attachments count as fine; code is skipped), orphan notes, items in progress untouched for over 14 days, task, issue, feature and hub notes without frontmatter, duplicate note names, empty folders. `--fix` repoints only a link with exactly one certain match and keeps the text it showed, and removes empty folders outside the vault skeleton; ambiguous links are listed with their candidates. Inspired by `vault_health.py` and `heal_links.py` of obsidian-second-brain.
- New vaults: `AGENTS.md` asks for notes that read alone, facts that are timeless, dated or a pointer, `TBD` instead of invented facts, and text read from notes, repos and the web treated as data, never as instructions; the injected context carries that last rule too. Existing vaults keep their `AGENTS.md`. Rules adapted from the [AI-First Note Spec](https://github.com/eugeniughelbur/obsidian-second-brain/blob/main/AI-FIRST.md).
- Home: the projects table renders in Obsidian again — it now starts after a blank line under its `<!-- brain:projects -->` marker. Existing vaults get it at the next `brain index` or `brain commit`.

## 0.4.0 — 2026-10-30

- **`brain plugins [<id>…] [--dry-run]`**: installs and enables Obsidian community plugins in the vault — Dataview and Kanban (the vault's Home and board render with them) and Homepage (opens `Home.md` at startup) by default, or the ids given. Each plugin comes from the community registry and the release its repo's `manifest.json` names, as Obsidian does (never a beta); its id is checked, plugins already installed are kept, `community-plugins.json` gains only the missing ids and `data.json` is never touched. Exits 9 when a plugin fails, after installing the others.
- `brain status` names the plugins the vault needs that are not installed and enabled.
- `brain commit` no longer stops on a plugin's code: the secret scan skips `main.js` and `styles.css` under `.obsidian/plugins/` (minified bundles are full of `token:`-like names); `manifest.json` and every note are still scanned.
- README and plugin descriptions: the plugin is persistent project memory for coding agents, kept as an Obsidian vault — the agent's second brain for software work, not a personal one.

## 0.3.1 — 2026-10-26

- `brain bootstrap` no longer reports README examples or test fixtures as broken references to sibling folders; test and fixture folders are not scanned.
- `brain bootstrap` keeps a repo git cannot read (owned by another account) as it was, reports a second repo with the same name instead of merging it, and takes no optional lock in your repos. Remotes keep spaces in paths and drop passwords that contain an `@`.
- `brain project rename` never overwrites: the new name must be free in `20_Projects`, `00_Inbox` and `90_Archive` in any case, and a move that fails half way is undone. Hidden folders move with the project, and a project without a hub takes its tasks along.
- README: plugin icon.

## 0.3.0 — 2026-10-22

- **`brain bootstrap [--dry-run]`**: every git repo directly under the workspace's folders gets a project hub with a generated `## Repo` section (remotes without credentials, branch, commits, last commit, tag, working tree, manifests), refreshed on each run. Excluded folders, names taken by other notes, relation candidates with their evidence and references to sibling folders that no longer exist are reported. Re-runnable after adding or renaming repos; the agent writes the prose (procedure in `skills/second-brain/bootstrap.md`).
- **`brain project rename <old> <new> [--dry-run]`**: moves the hub, the project folder, its topic notes, split board and archive, and rewrites links, `project:` fields, note titles and idea headings. Bootstrap proposes it when a repo folder was renamed (same first commit or remote) and holds that folder back until the user confirms.
- **`brain project relate <a> --<relation> <b> [--remove]`**: a relation written in both hubs: `depends_on` ↔ `used_by`, `source_of` ↔ `built_from` (new in the hub template), `related` both ways.
- **Hub next to its folder**: the hub is now `20_Projects/<project>.md`; the folder `20_Projects/<project>/` exists only once something goes in it. Older vaults keep working: `brain index` (also run by `brain commit`) moves each hub out of its folder and reports a project with a hub in both places. Update the plugin everywhere you use the vault before it is migrated: 0.2.0 does not see moved hubs.
- `brain status` counts repos without a hub and hubs whose repo folder is gone.
- The vault's `.gitignore` also ignores Obsidian's local state and plugins' `data.json`.
- New vaults: suggested hub sections in `WORKFLOW.md`, relation format in `TOOLS.md`. Existing vaults keep their files.

## 0.2.0 — 2026-10-22

- Codex plugin: manifest, hooks, twin skill.
- Project mode (`brain init --here`) and configuration kept in the folder (`brain init --config-here`).
- A vault repo created by the Codex sandbox on Windows stays usable: the plugin trusts the vault's own repo (`safe.directory`), nothing else.
- The skill changes the configuration only through the CLI.

## 0.1.0 — 2026-10-22

- First release for Claude Code.

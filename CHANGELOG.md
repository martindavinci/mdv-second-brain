# Changelog

## 0.19.0 — 2026-12-31

Notes that are never left half written, and what a user of several sessions at once asked for.

- **A command killed half way does not leave a cut note**: the new text is kept aside until it is written, and the next command that writes finishes it. The note stays the same file, with its creation date and rights.
- **`brain keep-out`**: words that must not get out (a client, a project nobody knows yet, the names of the other workspaces). `brain commit` and `question export` stop at them, `board lint` and `brain check` say them, and `keep-out check` looks at a repo before a push: messages, authors, file names, text, tags, and the path of your home folder. The list stays on your machine.
- **`brain live`**: what is live now, from `brain live add <component>@<version> --commit <sha> --cards "<card>"`; a session starts with what is live of its project; `live off` when something is not there any more.
- **`brain number`**: numbers several sessions share. `take <series> --for "<card>"` gives the next one, and two sessions never get the same.
- **`brain wrap "<card>"`**: what a card still misses before you leave it, with the command for each.
- **`--file`** for `task`, `issue`, `question` and `switch add`: many at once, a line each, with `--dry-run`.
- **`brain note replace "<note>" --old --new`**: only when the old text is there exactly once.
- **`checkpoint --facts "<topic>=<text>"`** changes one topic and keeps the others. A text without a topic now replaces only what has none; `none` still clears everything, and `--facts-file` still replaces everything.
- **`brain attention --for user|agent`**: what you decide apart from what an agent can go on with. New field `for` in the feed (still version 1).
- **`question export --top <n>`**: a few questions at a time, the urgent ones first, then those about something still off, then the oldest.

## 0.18.0 — 2026-12-31

From a week of use with several sessions at once.

- **Sessions with nobody in front of them get no context**: `codex exec` and `claude -p` started in a folder of a workspace received titles and states of the cards, also when they only had to draw an icon. They now get nothing and leave no state. If a script of yours counts on the brain, start it with `MDV_SECOND_BRAIN=on`; `MDV_SECOND_BRAIN=off` silences the hooks in any session. The CLI works as before.
- **A newer version is announced**: at most once a day a session start says which version is installed and which is out, with the commands to update; after an update, the first session gets three lines of what is new. The plugin's public repo is asked for its tags in the background, once a day at most; `"updateCheck": false` turns it off.
- **`task done --left "<what>"`** (issues too, repeatable): what is still to prove stays in the card as open boxes under "Proofs left", and in `attention` and `resume` until it is ticked; the card is not archived before. `done` also says which other boxes of the card are open. `note tick` takes the box that says exactly the text given before the ones that contain it.
- **`brain commit`** says the sha, how many files went in and how many stayed out; with `--json`: `sha` and `files`.
- **`brain sessions`** lists only the sessions that did something and counts the others (`--all` shows them). The state file of a session that did nothing goes after a day instead of thirty.
- **`distil --reports`** looks for a lesson only in its own destination and shows the sentence it found, as "similar"; it said "already there" for the title of a card in a generated list, or a line about something else. With `--json`, `there` is now `similar: { at, text }`. `distil "<lesson>"` leaves the generated lists out too.
- **`report add`** says at once when a destination is not known, and which are; `->` works like `→` in front of a note, a link, a file that is there or a destination of yours.
- **The secret scan** no longer stops a commit at a line of code that only reads a password (`password = load(x)`). A line where a value may be written still does, and notes, `.env`, YAML and shell files are read as before.

## 0.17.1 — 2026-12-28

- **The vault's lock**: when a command had been at work for over ten minutes and the system was too slow to say when it started (over 5 seconds, on a busy Windows machine), another command took its lock and both could write. The lock now stays, and the other command says the vault is locked. Since 0.16.1.

## 0.17.0 — 2026-12-28

New ways to look before acting, and to go back to work. All of them were proposed by a user; every command that only shows something writes nothing.

- **`brain resume "<card>"`**: one card to go back to, with its state, the first open box, the last proof, who holds it, and only the hand-offs and checkpoint lines that link it. It does not take the card.
- **`brain hand-off accept`** and **`release`**: one session does the work and the others see which; with `--task` it takes the card too, both or neither. A hand-off accepted by a session at work is answered by that session (`--force` when the user says so).
- **Proofs per destination**: a card whose work goes to several places (`task add --destination api@staging --destination client@windows`, or `task destinations`) keeps a dated proof for each, by revision. None speaks for the others, and closing the card says which are not live. Other cards are as before.
- **`brain graph impact "<node>"`**: what to check when a node changes, with the way there, the rules, open cards and questions.
- **`brain board diff`**: what the readers of a published page would see change. Pages published before this version count a moved card as one new and one gone.
- **`brain health --visibility`**: whether context, search, indexes, boards, the public board and git agree on which notes may be seen; counts and reasons, no names.
- **Previews**: `commit --dry-run` (each file, and why it goes in or stays out), `task sync --dry-run` (and `--expect <id>` to run just that), `index --plan` (how much would be archived, by kind, and what does not add up first).
- **`status --explain`** says why this vault was chosen, **`search --explain`** why a note is a result, **`attention --new-since <date>`** lists only what appeared from a day on.
- **`brain checkpoint`** names the fields it saved; `--receipt` reads them back, `--log` can be repeated, and it fails instead of saying "saved" when a field did not reach the file.

Fixed along the way:

- The logs and second copies versions up to 0.16.0 made of private notes (`*.local — Log.md`, `*.local (2).md`) were still found by `search` and the lists. They are now as private as the note; `brain health` counts them and says how many git tracks.
- `search` did not see the headings of notes with Windows line ends.
- An idea with the id of an archived one but other words was lost when archived.
- A sync of the boards stopped half way by a file another program held could lose the text of a card on its way to another board. What was already written is now put back.
- 0.16.1 never committed an ordinary note named like those leftovers (`Reboot srv.local (3).md`). Only the ones in `90_Archive/` are private now.
- A card typed with a dot first (`.env cleanup`) got a file no list shows, and every later sync stopped there.
- `show --section` and the state of a card no longer take a heading inside a code block for a section.
- A blank value given to `checkpoint` saves nothing and says so.

## 0.16.1 — 2026-12-28

Faults reported by a user of 0.16.0 who runs it with Codex; most of them concern Claude Code too.

- **Codex sessions opened within a minute of each other** shared one name, because their ids start with the time: they wrote over each other's checkpoint and steps, could release each other's resources and did not see each other's hand-offs. They now have names of their own (`019b6a10-3f2a1c`). Claude Code's ids are random and keep their 8 characters. A section written before under the short name goes on when only one session can own it; a resource or a note a Codex session claimed before the update is freed with `--force` or when it expires.
- **`brain checkpoint --open "<text>"`** lost its text and still said "checkpoint saved" (only `--open="<text>"` worked). A value left out, or text outside a flag, now saves nothing and says so.
- **Private notes** (`*.local.md`) in `Tasks/`, `Issues/` and `Features/` got a card, went in the indexes, and a long Log was moved to a file that was no longer private and could be committed. The upkeep no longer touches them, and what older versions took out of them is never committed. If your vault had such a note, look for `*.local — Log.md` in `90_Archive/` and in its git history.
- **Two cards of one note** become one with the lines, tags and dates of both; until now those of the second were lost.
- **Two ideas with the same words** under two projects are both archived; one was lost.
- **`brain question import`**: reading the same export again could answer the same question of another project. The heading decides; when the file does not say which project, nothing is written and the question is listed.
- **A title typed on a project's own board** that is the title of another project's card no longer moves that card: it stays as typed, and `sync`, `index` and `commit` say so. A link still means that card.
- **Boards of the Kanban plugin**: a lane with a card limit, "In Progress (5)", is that lane; what is indented under a card goes with it also past a blank line.
- **`brain project rename`** takes along the project's graph (settings and builds), its questions, switches and rules, and the links with a path.
- **`brain check`** says what it could not check: a rule whose graph has no readable build, a text that must not be in a file too long to read whole. With `--json`: `complete` and `unchecked`.
- **`brain graph holes`**: a node only a guess asks for is listed apart, not as a hole.
- **`brain recap --project --since`** names only the notes of that project.
- **A step left open** for over 12 hours stays out of the totals also after the next one starts.
- **The vault's lock**: a command still at work keeps it past ten minutes, and no command removes the lock of another.

## 0.16.0 — 2026-12-27

- **The dependency graph of a project**: `brain graph` answers "if I touch this, what breaks?" with connections read from the project's own files. A command of the project prints nodes and connections as JSON (docs/graph-format.md); `graph setup` says which, `graph build` runs it.
- `graph why` shows what a node comes from and what asks for it, with file and line; `graph path` the shortest way between two; `graph near` a neighbourhood as Mermaid; `graph page` one HTML file to search it all.
- `graph holes` lists what is asked for but can never be reached, and what is reachable but of no use. A connection the reader only guessed makes a doubt, never a hole.
- `graph diff` compares with the build before, or with the one made at a commit: connections and values new, gone or changed, and nodes that can no longer be reached.
- **Notes tied to it**: a card with `--touches` gets the changes of its nodes in its Log when it is done; a rule with `--link` counts as failed in `brain check` once its connection is gone; a question with `--about` goes out with the value of today and says when it has changed.

## 0.15.0 — 2026-12-27

For work split over several sessions.

- **Who works on what**: `brain task take "<name>"` gives a card to this session. The others see it at their start and cannot take it (exit 9) until the session closes it or gives no sign of life for a day. `brain sessions` lists each session with its cards, since when, and its last sign of life; `brain recap --by-session` says who did what.
- **Hand-offs**: `brain hand-off add` leaves work to another session as a note. The other sessions see it when they start; `hand-off done --answer` closes it with what was done, and two weeks later it goes to the archive like a finished card.
- **Reports**: `brain report add` keeps what a session found, with the lines still to distil. `brain distil --reports` puts the open lines of every report together by destination, says where one is already written and which reports can be closed; `report mark` ticks them.
- **Questions for others, in number**: each has a short number that `question done` takes; `list --match` and `--older` filter them; `--topic` groups them in the export and `--urgent` puts them first.
- **Switches**: `brain switch add` records what is ready but still off, who decides, and values that are only placeholders. They come up in the attention queue after 14 days, and `brain check` counts the placeholders before a release.
- **Rules**: `brain rule add --check` records what must stay true and how to see it. The ones nobody checked for 90 days come up in the attention queue; `rule verify --proof` renews one. The brain never runs what a rule says to check.
- **Templates of the vault**: `--template <name>` on `task`, `issue`, `report` and `hand-off add`, and the new `note add`. `{{title}}`, `{{date}}` and `{{time}}` are filled as in Obsidian, with a format too (`{{date:DD/MM/YYYY}}`); the type, title, project and state of a card are never the template's.
- **A short command**: `brain launcher` writes `brain` in a folder of your PATH. It runs the newest installed version, so it does not expire with an update.
- In Claude Code the session is known even without `--session`: `brain commit` run there by hand takes that session's work (`--all` for everything).
- The attention feed has two new kinds, `switches` and `rules-due` (docs/feed-format.md).

## 0.14.1 — 2026-12-27

- **`brain commit` takes the work of its session**, not of all of them: what only another session wrote in the last day stays out and is listed with that session. Files no session claims (a note written in Obsidian) still go in, and so do the files several sessions write, such as the board and the daily, with the first commit. New: `brain commit -m … <note or path>…` takes only those, `--all` takes everything, as before. Without a session nothing changes.
- **More secrets stop a commit**: tokens of chat bots, a password written with no `=` or `:` ("pw …", "password …"), and "user / password" pairs. Names of code and versions (`OAuth2Client`, `Windows11`) are not taken for one, and a very long line costs nothing. A long mixed string soon after a word such as token, key or login does not stop it: the commit names the line, without quoting it.
- **A finished card no longer says "New, not started."**: the stock state follows the lane (`Started on`, `Completed on`, `Discarded on` and the date), also for a card dragged in Obsidian or born with `--status in-progress`. A state someone wrote is never touched.
- **Long titles** are cut after a whole word and never inside a parenthesis, and `add` says so. Two titles alike up to the cut are two notes (the second gets " 2"), each found by its own title; notes made before are still found.
- **Doubles**: `question add` refuses a question already open for the same group and project (exit 6); `question add`, `task add` and `issue add` name up to three that say much the same.
- **A git worktree is its main repo's project**: cards made in it go there, and `bootstrap` and `status` no longer count it as a repo without a hub. One you gave a hub keeps it; playbook checks read the files of the worktree you are in. The attention queue still looks at its branch and files.
- **`brain init` without a language** changes nothing instead of leaving the folder mapped to a brain that answers nothing; with `--quick` it takes the system's language and says which.
- **The Stop reminder** names the cards the session worked on instead of "the active note", tells the agent not to write its reply again, and waits 20 minutes after the last write to the vault (`stopThresholdMinutes`, until now 0). A session that wrote nothing there is still reminded at once.
- **Messages that help**: `not found` names the closest notes; `done` on a closed card says since when; `check` without playbooks says what they are and how to start; `note status` is named in the help of `task move` and wherever a state is too long, also right after a file tool left it so.
- **Less noise**: `brain workspace notices <name>` keeps folders of reports out of the orphans (`--skip-orphans`) and turns off the line about repos without a hub and hubs without a repo (`--repos off`); an oversize note one session has claimed (`note claim`) is no longer offered to the others. The state of a `Distil <note>` card says when it was closed, and the new size when it opens again.
- **The vault's lock**: a command that takes long keeps it (until now another one broke it after 30 seconds), and a file written by an editing tool is put on its session's list without waiting for it.

## 0.14.0 — 2026-12-25

- **A brain that is off says so**: a session opened in a folder no workspace is mapped to that holds a known vault (a parent folder of repos with the vault among them), or in a repo next to that vault, gets one line with the `brain workspace map` command. At most once a week, never in an ignored folder, for a drive or volume root, the home or its `Documents`; when the vaults are several they are not named.
- **A vault that cannot be reached** (a drive not connected) gets one line at session start instead of silence. The log gets one line while it lasts, not a stack at every event, and the context comes at the first prompt after the vault is back. The CLI says "vault not reachable" (exit 8) and how to change its folder; `brain workspace list` marks it.
- **`brain health` shows the hooks' errors** of the last 14 days, grouped with how many times and when last; the ones that name another workspace are only counted.
- **After a compaction or a resume a session gets its own checkpoint back**: until now it got the last one of another session. New: `brain checkpoint --facts "<text>"` (or `--facts-file`) keeps what cannot be found again — paths, live commits, rules in force — and it comes back with it. At most 1500 characters, replaced each time, never in git.
- **Written is not tried**: `brain task|issue stage "<Name>" written|built|tested|live`, with `--proof` needed from `tested` on and kept in the Log. Lists and the session context show it, and `done` says when the stage is below `tested`.
- **Changes made by shell commands count** (Claude Code): at the end of a turn the Stop hook asks git what changed in the repo of the folder and in the repos the turn's commands name, so work done with scripts gets the checkpoint reminder too. A checkpoint made after the change is enough; a turn whose commands only read, or only call the brain, asks nothing. While other sessions work in the same vault, a file counts only when a command names it or its folder. Commands run inside a subagent are not seen.
- **`brain distil` knows more places**: `--target <name> --path <folder> --when "<which lessons>"` adds a destination of yours, such as the source of a plugin or a folder of skills, for the workspace or for all (`--all`); an installed plugin copy is refused, since the next update replaces it. It also shows which destinations another agent holds now, and the lessons much the same that another session asked about in the last day, so that parallel sessions do not write the same one twice.

## 0.13.1 — 2026-12-14

- **Other places for the board**: `places.md`, next to the skill, gives the agent starting points for publishing the filtered cards where the team already is (a Discord, Telegram or Slack message edited in place, Trello, Google Sheets, Google Apps Script, a Cloudflare Worker, a host of yours) and the rules that hold for all of them: only what is on the page, keys from the environment, one address per place. Ideas, not commands: the plugin has no code for them.

## 0.13.0 — 2026-12-14

- **The board for people without the vault**: `brain board html [--out <file|folder>]` writes the board as one static page (search, tag filter, done cards by date and cut to the latest, "new" and "no news for a while" marks), for the cwd's project, `--project <p>` or, only when asked, `--all` of them. Never on it: cards tagged `#internal` (on the card, under it or anywhere on its note), the Kanban archive, the columns and tags you leave out (`Discarded` by default), `Distil <note>` cards, lines under a card, note names behind an alias, `#area/…` and `#status/…` tags. A card that looks like it holds a secret stops it (exit 5).
- **Where the page lives**: the CLI uploads nothing; the agent publishes the file with its own tool, and `brain board published --slug <s> --version <v> [--target <name>] [--url]` keeps the address in `.brain/`, one per target (`artifact`, `site`, a name of yours), so that a later session updates the same page. An address belongs to one project's page: it is refused for another. `--forget` when the page is gone; `project rename` keeps it.
- **`brain board lint`**: the cards of the page that hold a commit hash, a path, an email, a word of your list, something like a secret or a placeholder, show a note's name, miss the title or the date, or are checked in the wrong column. It never fails.
- **`brain board setup`**: from then on the cards the CLI adds or moves are written for others too, `[[note|title]] @{YYYY-MM-DD}`; the date follows tasks and issues from lane to lane, also when dragged in Obsidian. Settings: title, language, colour, columns and tags left out, words for lint. `--off` goes back to plain cards and keeps what must not go out. Without it the cards are written as before.
- When what others see changed since the last publication, `brain commit`, the Stop reminder and the session context say it in one line. The procedure for the agent is in `board.md`, next to the skill.
- **`brain note status "<task or issue>" "<text>"`** replaces the state of a card's note, in the section the note has for it (`Status`, or `Stato` in an Italian vault): until now no command could, and agents added a second section.
- **The skill, audited against the CLI**: activation moved to `activation.md` (a seventh less text in every session), with the questions that count for each choice; a `repos:` line in `brain status` no longer starts a bootstrap; what project mode does not have; the three meanings of `commit`'s exit 5; `commit` takes the whole vault. `brain distil` also looks at the skills in `.agents/skills`.
- **Sessions of several days**: the first section of a new day carries Status, Next and Open from the session's previous one instead of starting from "just started"; the previous section is found also once its daily was archived. The Stop reminder names the daily of now, also right after midnight.
- A card typed in Obsidian with a date or tags at its end (`New shop @{2026-12-14} #fix`) keeps them on the card: they no longer end up in the note's name and title. A date kept as a link (`@[[2026-12-14]]`) or an embed is no longer taken for the card's note.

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

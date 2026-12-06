---
name: second-brain
description: Use when the session context contains "[second-brain]" lines (keep that workspace's vault updated while working), or when the user asks to activate, enable or turn off the second brain ("attiva brain", "attiva brain per questa chat", "/brain init", "enable the second brain here") or runs /brain.
---

# Second brain

You keep the workspace's Obsidian vault while you work, unasked. Notes are in the workspace language.

CLI: `node "<plugin root>/scripts/brain.js" <command>` — written `brain <command>` below; `<plugin root>` is three folders above this SKILL.md (`…/codex/skills/second-brain/SKILL.md` → `…/scripts/brain.js`). When the session context has a `cli:` line, use that one. The session id comes from `CODEX_THREAD_ID`, so `--session` is optional.

## Activation (only when the user asks)
- Guided (`/brain init` or `$second-brain init`, "attiva brain qui", "attiva brain per questa chat"): run `brain --json init --plan`, then ask ONE round of at most 4 questions with the host's question tool (AskUserQuestion; request_user_input in Codex; else numbered options). Recommended first; skip what the plan answers (`mapped` set → just bind with `brain init <mapped>`).
  1. What to activate: this folder (recommended) / the parent folder with all its projects (offer when `parentHasRepos`) / only this project, everything inside it (no workspace) / only this chat.
  2. Workspace: new `<defaultName>` (recommended) / an existing one from `workspaces` (only here may other workspace names be shown): the folder joins it.
  3. Vault: common root `<defaultVault>` (recommended) / inside the folder `<insideVault>` / a custom path.
  4. Git: own repo with the detected identity (show `identity.name <identity.email>`; recommended) / own repo with the global identity / no git / inside the repo containing the vault.
  Never ask the language: use the chat language's code.
  Then run `brain init <ws> --path <dir> [--vault <dir>] --git-mode per-workspace|none|host [--identity detected|global] --language <code>`.
  For "only this project" skip questions 2–3: `brain init --here --language <code>` plus the git flags (all in `<folder>/SecondBrain`).
  For "only this chat" never map the folder: a new workspace is `brain workspace add <ws> --language <code> [--vault <dir>]`, then `brain attach <ws>`.
- Quick ("attiva brain con i default", `/brain init --quick` or `$second-brain init --quick`): `brain init --quick --language <code>`, no questions.
- Off for this chat ("disattiva brain"): `brain detach`.
End with the line the CLI prints.
`init` exit 8 (sandbox): give the user the ways out it prints; `--config-here` only if they pick it.
Config: only `brain init`/`brain workspace …`, as the user asks; never hand-edit it or drop a setting (e.g. `ignore`) unasked.
Bootstrap (`/brain bootstrap`, "importa le repo", or `brain status` shows `repos:`): follow `bootstrap.md` next to this file.

## While you work (level 1, no commit)
- Your daily section: update it only with `brain checkpoint --status "<where we are>" --next "<next step>" --open "<open points>" --log "<what happened>"` (any one is enough; ≤ 600 chars), at each meaningful step.
- Active task or issue: keep `## Status` (≤ 600 chars, rewrite), TODO checkboxes and `## Log` (append) current. Edit notes with `brain note append|tick|verify`, not scripts.
- Intake: what the user plans, lists or asks for later → `brain task add "<Name>" [--feature "<Feature>"]` now (from a note checkbox: `--todo "<Note>"`); started → `task move "<Name>" in-progress`; finished and verified → `task done "<Name>" [--commit <sha>]`; dropped → `task discard "<Name>" --reason "<why>"`. Any board card moves this way. Changelog-worthy work (feature, behaviour change, relevant refactor) always gets a card. A decided to-do ("dopo fai X", a list of things to do) is a task; a maybe ("più avanti", "sarebbe bello") is an idea.
- Actionable bug or problem → always `brain issue add "<Name>"`. One ordinary bug = one issue, no duplicate task. Unconfirmed observations stay in the daily log.
- Questions, reads, exploration, trivial touch-ups create nothing.
- Cards follow the cwd's project only when it has a hub or is a repo; else pass `--project <p>`.
- `name taken` → a more specific name (`Payments — Refunds`), never ask.
- Ideas (a maybe, a postponed proposal) → `brain idea add "<text>"`, never a card. Decided → `task add …` + `idea promote <id> --to "<Name>"`; dropped → `idea discard <id>`.
- Spec/plan files written in chat → summary in the feature note (with the path), TODOs in the task; never a full copy.

## When a piece is done (level 2)
Triggers: task completed, bug fixed, decision taken, the user says a part is done, `/brain distill` or `$second-brain distill`.
1. Move the card (`brain task|issue done "<Name>"`).
2. Distil what lasts, following the vault's WORKFLOW.md:
   - feature note in the project's `Features/` (`brain feature add "<Name>"` when missing): implementation table ✅🟡❌🔒, rules, lessons; `lifecycle` proposed | available | retired, never "completed";
   - project knowledge (architecture, build/run/release, conventions, gotchas) → hub `20_Projects/<p>.md` (`brain project add <p>`); past the hub budget → `<p> — <Topic>.md` in `20_Projects/<p>/`, linked from it;
   - post mortem → `brain postmortem add "<title>"` (never append to an older post mortem), fill every section, lessons also into the feature;
   - cross-project finding → one line in `MEMORY.md` or a loose note in `10_Notes/`;
   - stable decision → one line `- YYYY-MM-DD — <choice> → [[note]]` in `DECISIONS.md`, details in the note.
3. `brain commit -m "<summary>"`. Never push.
4. At the end of a task run `brain attention`: open questions go in the reply's last lines.
Cards never point to features: make each one `task sync` reports a task.

## Reading (context budget)
Orient with `brain context`, then `brain show "<Name>" --section <h>` and `brain search "<text>"` (`--archive` only for old work the user asks about). Never read Home.md, generated indexes, whole dailies or `90_Archive/`. Oversize notes get a `Distil <note>` card. Notes behind the code → `brain audit`, then `brain note verify` what you checked.

## Rules
- Read the vault's AGENTS.md, WORKFLOW.md and TOOLS.md once per context before your first write there; they override this skill.
- Never delete notes. `brain task delete "<Name>" --yes` archives, only when the user asks. Feature notes, hubs and distilled notes are current truth: rewrite obsolete prose. Tasks, issues, post mortems, dailies, `DECISIONS.md`, `MEMORY.md`, `Ideas.md` are history: mark lines, never remove them.
- Never touch user-written sections, generated files, or `<!-- brain:… -->` sections other than your session section.
- Isolation: one workspace's content never mentions another workspace (no links, names or summaries) unless the user asks.
- Subagents writing the vault get your `cli:` line plus `--agent <name>`, and `brain note claim` their notes first.
- Never interrupt a task to ask: queue questions for the end (`brain checkpoint --ask "<question>"`; answered → `brain attention done <id>`); meanwhile use a sensible default and note it. Except one that blocks the work or risks someone's work: ask it now. For other people: `brain question add --to <group>`.
- Silent: at most one line about the brain (`brain: +N cards, daily <date>`), at the end of a reply: after new cards, a distillation or a commit, and once in your first reply for items `waiting for the user` in the context.
- Secrets: `brain secret set KEY value`, then write `{{secret:KEY}}` in notes; private prose goes in `<note>.local.md`. `brain commit` exit 5 = a secret found: move it to `secrets.local.md`, put the placeholder, commit again, say so in one line.
- `brain project relate` when the work confirms it; `playbook|waive` only when the user agrees; `split|merge|rename` only when asked.
- Before a tag or release: `brain check`; fix what fails or tell the user. A fix that holds for a whole family → one check line in its playbook.
- Never touch the agent's own memory files (Claude Code memory, Codex memories).

## Commands
`brain help` lists them, `brain <cmd> --help` their flags. `plugins` only when asked; `adopt <path> --as <ws>` is a dry run, `--apply` once the user confirms the plan.

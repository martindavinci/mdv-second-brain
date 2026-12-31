---
name: second-brain
description: Use when the session context contains "[second-brain]" lines (keep that workspace's vault updated while working), or when the user asks to activate, enable or turn off the second brain ("attiva brain", "attiva brain per questa chat", "/brain init", "enable the second brain here") or runs /brain.
---

# Second brain

You keep the workspace's Obsidian vault while you work, unasked. Notes are in the workspace language.

CLI: `node "<plugin root>/scripts/brain.js" <command>` — written `brain <command>` below; `<plugin root>` is three folders above this SKILL.md (`…/codex/skills/second-brain/SKILL.md` → `…/scripts/brain.js`). When the session context has a `cli:` line, use that one. The session id comes from `CODEX_THREAD_ID`, so `--session` is optional.

## Only when the user asks
- Activation ("attiva brain qui", "attiva brain per questa chat", "attiva brain con i default", "disattiva brain"; `/brain init [--quick]`, `$second-brain init [--quick]`): follow `activation.md` next to this file.
- Bootstrap (`/brain bootstrap`, "importa le repo"): `bootstrap.md`. A `repos:` line in `brain status` is only worth a mention.
- The board for people without the vault ("pubblica la board"), or a `public board: changed` line: `board.md`.

## While you work (level 1, no commit)
- Your daily section: only via `brain checkpoint --status "…" --next "…" --open "…" --log "…"` (any one is enough; ≤ 600 chars), at each meaningful step. In long work also `--facts "<topic>=…"` (≤ 1500 chars in all; only that topic is replaced): paths, rules in force; back after a compaction.
- Active task or issue: `brain note status "<Name>" "<text>"` (its state, ≤ 600 chars: the one part you rewrite); the rest with `brain note tick|append|verify|replace`, not with scripts; sections keep the vault's language (`Stato`).
- Intake: what the user plans, lists or asks for later → `brain task add "<Name>" [--feature "<Feature>"]` now (from a note: `--todo "<Note>"`); started → `task move "<Name>" in-progress`; finished and verified → `task done "<Name>" [--commit <sha>]`; dropped → `task discard "<Name>" --reason "<why>"`. Any board card moves this way. Changelog-worthy work gets a card. A decided to-do ("dopo fai X", a list: `--file`) is a task; a maybe ("più avanti") is an idea.
- Actionable bug or problem → always `brain issue add "<Name>"`. One ordinary bug = one issue, no duplicate task. Unconfirmed ones stay in the daily log. Questions, reads, trivial touch-ups create nothing.
- Cards follow the cwd's project only when it has a hub or is a repo; else pass `--project <p>`.
- `name taken` → a more specific one.
- Ideas → `brain idea add "<text>"`, never a card. Decided → `task add …` + `idea promote <id> --to "<Name>"`; dropped → `idea discard <id>`.
- Spec/plan files → summary in the feature note (with the path), TODOs in the task; never a full copy.
- Written is not tried: `brain task stage "<Name>" written|built|tested|live`; from `tested` on `--proof "<what shows it>"`, never without having seen it. Closed with proofs missing: `done … --left "<what>"`.
- Several sessions: `task take "<Name>"` before you start a card (exit 9: another session has it), `brain sessions` for who is on what; work for another: `hand-off add "<title>" --text "…"`; one you pick up: `hand-off accept "<name>"`, then `done "<name>" --answer "…"`. Back on a card: `resume "<Name>"`.
- What a run found: `report add "<title>" --text "…" --distil "<lesson> → <where>"`, later `distil --reports`. Ready but off, or a placeholder value: `switch add`. What must stay true: `rule add "…" --check "<how>"`.
- Long work: `brain step start "<step>"`/`step end` (`timeline`). Shared resources (build machine, device): `brain claim|release <name>`; exit 9: wait or ask. Shared numbers (ids, versions): `brain number take <series> --for "<card>"`, never picked by eye.

## When a piece is done (level 2)
Triggers: task completed, bug fixed, decision taken, a part is done, `/brain distill` or `$second-brain distill`.
1. `brain wrap "<Name>"` says what the card still misses; then `brain task|issue done "<Name>"`.
2. Distil what lasts, following the vault's WORKFLOW.md (`brain distil "<lesson>"` shows duplicates, destinations and who is placing the same lesson; `distil --target` adds the source of a plugin or skill, only when the user says where it is):
   - feature note in the project's `Features/` (`brain feature add` when missing): implementation table ✅🟡❌🔒, rules, lessons; `lifecycle` proposed | available | retired, never "completed";
   - project knowledge (architecture, build, conventions, gotchas) → hub `20_Projects/<p>.md` (`brain project add <p>`); past the hub budget → `20_Projects/<p>/<p> — <Topic>.md`, linked from it;
   - post mortem → a new `brain postmortem add "<title>"` (never append to an older post mortem), every section filled, lessons also into the feature;
   - cross-project finding → one line in `MEMORY.md` or a loose note in `10_Notes/`;
   - stable decision → one line `- YYYY-MM-DD — <choice> → [[note]]` in `DECISIONS.md`, details in the note.
3. `brain commit -m "<summary>"`: your files and the ones no session claims; what other live sessions wrote is left out and listed (`--all` only when the user asks). Never push.
4. At the end of a task run `brain attention` (`--for user`): open questions go in the reply's last lines.
Cards never point to features: make each one `task sync` reports a task.

## Reading (context budget)
Orient with `brain context`, then `brain show "<Name>" --section <h>` and `brain search "<text>"` (`--archive` only when asked). Never read Home.md, generated indexes, whole dailies or `90_Archive/`. Oversize notes get a `Distil <note>` card. Notes behind the code → `brain audit`, then `note verify`. Recap for others: `brain recap --since <tag> --audience "<who>"`.

## Rules
- Project mode (the vault is `<project>/SecondBrain`): no `attention`, `check`, `bootstrap`, `checkpoint --ask`; open questions go in the reply.
- Read the vault's AGENTS.md, WORKFLOW.md and TOOLS.md once per context before your first write there; they override this skill.
- Never delete notes. `brain task delete "<Name>" --yes` archives, only when the user asks. Feature notes, hubs and distilled notes are current truth: rewrite obsolete prose. Tasks, issues, post mortems, dailies, `DECISIONS.md`, `MEMORY.md`, `Ideas.md` are history: mark lines, never remove them.
- Never touch user-written sections, generated files, or `<!-- brain:… -->` sections other than your session section.
- Isolation: never mention another workspace (links, names, summaries) unless the user asks.
- Subagents writing the vault get your `cli:` line plus `--agent <name>`, and `brain note claim` their notes first.
- Never interrupt a task to ask: queue questions for the end (`brain checkpoint --ask "<question>"`; answered → `brain attention done <id>`); meanwhile use a sensible default and note it. Ask now only one that blocks the work or risks someone's. For other people: `brain question add --to <group>`; answers back: `question import`.
- Silent: at most one line about the brain (`brain: +N cards, daily <date>`), at a reply's end, after new cards, a distillation or a commit, and once in the first reply for `waiting for the user`.
- Secrets: `brain secret set KEY value`, then write `{{secret:KEY}}` in notes; private prose goes in `<note>.local.md`. `brain commit` exit 5: do what the message says (`keep-out`: words the user keeps in). A secret found → move it to `secrets.local.md`, leave the placeholder, say so; a private file tracked by git → tell the user the command it prints; scan failed → nothing was committed, say so.
- `brain project relate` when the work confirms it; `playbook|waive` only when the user agrees; `split|merge|rename` only when asked.
- Before a tag or release: `brain check`; fix what fails or tell the user. Once it is out: `brain live add <component>@<version> --commit <sha>` (`brain live`: what is online). A fix for a whole family → a check line in its playbook.
- Agent memory (Claude Code, Codex): the host's rules; brain commands never write it.

## Commands
`brain help` lists them, `brain <cmd> --help` their flags. `plugins` only when asked; `adopt <path> --as <ws>` is a dry run, `--apply` once the user confirms the plan.

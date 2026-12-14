# Activation

Follow this only when the user asks to turn the brain on or off. Commands are written `brain …`: use the CLI line from the skill.

## Guided (`/brain init` or `$second-brain init`, "attiva brain qui", "attiva brain per questa chat")
Run `brain --json init --plan`, then ask ONE round of questions with the host's question tool (AskUserQuestion; request_user_input in Codex, when the current mode has it and within the number it accepts); else numbered options in the reply. Recommended first; skip what the plan answers (`mapped` set → just bind with `brain init <mapped>`).

1. What to activate: this folder (recommended) / the parent folder with all its projects (offer when `parentHasRepos`) / only this project, everything inside it (no workspace) / only this chat.
2. Workspace: new `<defaultName>` (recommended) / an existing one from `workspaces` (only here may other workspace names be shown): the folder joins it.
3. Vault: common root `<defaultVault>` (recommended) / inside the folder `<insideVault>` / a custom path.
4. Git: own repo with the detected identity (show `identity.name <identity.email>`; recommended) / own repo with the global identity / no git / inside the repo containing the vault.

Never ask the language: use the chat language's code.

Which answers count, and what to run:

| Choice | Questions | Command |
|---|---|---|
| a folder, new workspace | 2, 3, 4 | `brain init <ws> --path <dir> [--vault <dir>] --git-mode per-workspace\|none\|host [--identity detected\|global] --language <code>` |
| a folder, existing workspace | 2 (its vault and git stay as they are) | `brain init <ws> --path <dir>` |
| only this project | 4 | `brain init --here --language <code>` plus the git flags (all in `<folder>/SecondBrain`) |
| only this chat, new workspace | 2, 3 (git: the default, no question) | `brain workspace add <ws> --language <code> [--vault <dir>]`, then `brain attach <ws>`; never map the folder |
| only this chat, existing workspace | 2 | `brain attach <ws>` |

When the tool takes fewer questions than are left, ask about git last, in the reply, or take the recommended answer and say so.

## Quick ("attiva brain con i default", `/brain init --quick` or `$second-brain init --quick`)
`brain init --quick --language <code>`, no questions.

## Off for this chat ("disattiva brain")
`brain detach`.

## After
- End with the line the CLI prints.
- `init` exit 8 (sandbox): give the user the ways out it prints; `--config-here` only if they pick it.
- Config: only via `brain init`/`brain workspace …` as the user asks; never hand-edit it.
- In project mode (`--here`) there is no `brain attention`, `brain check`, `brain bootstrap` or `checkpoint --ask`: open questions go in the reply.

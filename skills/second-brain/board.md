# The board as a page for others

Follow this when the user wants people without the vault to see the board ("pubblica la board", "a page for the team"), or a `public board: changed since it was published` line shows up. Commands are written `brain …`: use the CLI line from the skill.

The CLI only writes a file. Publishing it is a step of yours, with the host's own tool, and who may open it is the user's choice.

Every command below takes the scope: none for the cwd's project, `--project <p>`, or `--all` (every project on one page: only when the user wants that). Use the same one in all of them.

## First time
1. `brain board setup` (with the user's agreement: it changes how cards are written). Ask once, together: the page's title, words that must never go out (`--lint-word`, repeatable), columns (`--skip-column`) and tags (`--skip-tag`) to leave out besides `Discarded` and `#internal`, which stay out anyway.
2. Clean the cards at the source, never the page: `brain board lint` lists what to fix. A card reads

   `- [ ] [[<note>|<title for others>]] — <one line of status> @{YYYY-MM-DD} #tag`

   The note keeps its name and all the internal detail (commits, paths, people); the alias and the status line are for the readers, in their language. `#internal` keeps a card off the page for good. Tags with a colour of their own: `#waiting/…`, `#blocked`, `#needs/…`, `#fix`, `#prio/…`; `#area/…` and `#status/…` are never shown.
3. Publish as below. A new page is private: tell the user that they share it themselves.

## Every time
1. `brain board lint`, fix what it lists. It finds patterns, not meaning: read the titles and status lines yourself too, for names and internal remarks.
2. `brain --json board html` → `project` (null = every project), `file`, `counts`, `lint`, and `published`: where the page already lives, per `target`. For your host's target, none there → a new page; one there → the same page, never a second one.
3. Publish `file`, kept private unless the user said who may see it:
   - Claude Code with an artifact tool, target `artifact`: create it, or republish on `slug` with `version` as the base version. On a version conflict read the live version and retry once.
   - Codex with ChatGPT Sites tools in its tool list, target `site`: create the site, or save and deploy a new version of the one in `slug`.
   - No such tool: give the user the file's path and say it is ready to host or send. Never upload it to a service the user did not name.
   - The user wants it somewhere else (Trello, Discord, Telegram, Slack, Google, a host of theirs), or the team cannot open the page: `places.md` next to this file.
4. `brain board published --slug <slug> --version <new version>`; for a site `--target site --slug <site id> --url <url>`. Skip it and the next session makes a second page.

The page was deleted → `brain board published --forget --target <target>`, then publish as the first time.
Publish without asking only where the user already asked for this page to be kept up to date; otherwise one line at the end of the reply says that it is behind.

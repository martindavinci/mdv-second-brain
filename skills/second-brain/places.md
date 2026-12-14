# Other places for the board

Ideas for when the host's own page is not enough: the team has no account there, or already lives in another tool. **The plugin has no code for any of these**: you write the few calls needed, for the place the user picks. The notes below are starting points from December 2026 and none was tried: read the service's official documentation before the first call, and try on a test board or channel.

## Rules for all of them
- The user chooses the place and who may see it. Offer one or two that fit, not the list. Private first.
- Send only what is on the page. After `brain board html`, the filtered cards are JSON in the file, in `<script type="application/json" id="data">`: `lanes[]` with `name`, `done` and `cards[]` (`t` title, `s` status line, `d` date, `g` tags). Never read the cards from the vault for this, never add note names, paths or the text of notes.
- Keys and tokens: from an environment variable the user sets. Never in the chat, the vault, the configuration, a command line that is logged, or your output; a webhook address is a secret too. Ask for the smallest permission, and for an account of its own when the token opens everything its owner sees.
- One way only: the vault wins. Update what is there, do not make a second one, and send only what changed. What left the page is archived or hidden there, not destroyed, unless the user asks.
- After the first publish: `brain board published --target <name> --slug <id there> --url <url>`, with the same scope as the page. More ids than one (a card map) go in `.brain/`, which git ignores, saved after every creation and not at the end: an error half way must not make duplicates.
- Sending is an action outside this machine: do it when the user asked for it, not from a hook. Tell the user how to take it down.

## A message that is edited in place
For a small team that already chats there. Send the open cards by column, not the whole board, and pin the message.

| Place | How | Mind |
|---|---|---|
| Discord | channel webhook: create with `?wait=true` to get the id, then `PATCH …/messages/<id>` | 2000 characters; `allowed_mentions` with an empty `parse` |
| Telegram | bot: `sendMessage`, then `editMessageText` | 4096 characters; the same text again is an error; no `parse_mode`, or escape the text |
| Slack | bot with `chat:write`: `chat.postMessage`, then `chat.update` | keep `channel` and `ts`; 12,000 characters |

## A board or a sheet
| Place | How | Mind |
|---|---|---|
| Trello | REST with key and token in the `Authorization` header: column → list, title → name, status → description, tags → labels | on the free plan either anyone with the link reads, or members who can also edit (10 in a workspace); the token opens every board of its owner; wait on 429 |
| Google Sheets | Sheets API, one row per card, one `batchUpdate` or `values.update` for the whole range; the user shares the sheet as viewer | `valueInputOption=RAW`, so that a title starting with `=` is not a formula; a service account sees only the sheets shared with it; clear the rows left over |
| GitHub Projects, Notion, Linear, Vikunja, Kanboard | their API, one item per card | check first who can read without paying or without an account; a self-hosted one must be kept up to date |

## The page itself, hosted elsewhere
| Place | How | Mind |
|---|---|---|
| Google Apps Script | web app whose `doGet` returns the page with `HtmlService`; a new version on the **same** deployment keeps the address | access is set on the deployment: only me, the domain, any Google account, anyone; its frame may limit the page: look at it before sharing |
| Cloudflare Worker + KV + Access | the Worker serves one KV value, each update is one `PUT`; Access lets in the emails listed | set up once by hand; turn Access on before the first upload; Pages instead leaves a public address per deploy |
| A host or server of the user | copy the file there with the tool they already use | a folder of its own, never the vault's; a public address is public even when nobody knows it |

Google Drive, Dropbox and the like show an HTML file as a download, not as a page: good for sending it, not for a link to open.

'use strict';
// The flags every command accepts, and its help. A flag not listed here is an error, so a typo or `--help` given to
// the wrong place never becomes data. Keys: a command, or "<group> <subcommand>".

const GLOBAL_FLAGS = ['json', 'session', 'workspace', 'config', 'agent', 'help'];
const GLOBAL_HELP = {
  json: 'machine-readable output',
  session: '<id> the agent session (checkpoint, attach)',
  workspace: '<name> act on this workspace instead of the one of the cwd',
  config: '<file> another configuration file',
  agent: '<id> who writes, for note and resource claims (default main for notes, this session for resources; give each parallel agent its own)',
  help: 'this help (also -h); runs nothing',
};

const ADD = {
  feature: '<feature> link the card to a feature note',
  status: '<todo|in-progress|completed|discarded> starting status (default todo)',
  project: '<project> the project (default: the cwd\'s, when it is a project)',
  'dry-run': 'print where the note would go, write nothing',
  todo: '<note>[#<heading>] the note section this card comes from (heading default TODO); done ticks its checkbox there',
};
const TEMPLATE = { template: '<name> start from this note of the vault template folder (Obsidian\'s own setting, else 80_Assets/Templates)' };
const TEXT = { text: '<markdown>', 'text-file': '<path> the text from a file (long or multi-line text)' };
const TOUCHES = { touches: '<node> of the project graph this work changes (repeatable): what changed in it goes in the Log when the card is done' };
const FILE = { file: '<path> many at once: a line each, all or none (--dry-run shows them first)' };
const WORDS_OK = { 'allow-words': 'also with words of brain keep-out in it (only when the user says so)' };
const COMMIT = { commit: '<sha> a commit of this work (repeatable): frontmatter commits + a Log line' };
const LEFT = { left: '<what> still to prove (repeatable): an open box in the card, listed by attention and resume until it is ticked (brain note tick)' };
const LIST = { status: '<status> only this status', project: '<project> only this project', blocked: 'only blocked items' };
const SHOW = { section: '<heading> only this section', 'max-chars': '<n> cut the text at n characters' };

const item = (kind) => ({
  [`${kind} add`]: { usage: `brain ${kind} add "<title>" | --file <path>`, flags: { ...ADD, ...FILE, ...TEMPLATE, ...TOUCHES, destination: '<component>@<environment> a place this work goes to, proven on its own (repeatable, two or more)' } },
  [`${kind} take`]: { usage: `brain ${kind} take "<name>" (this session works on it, and the others see it; moves it to in-progress)`, flags: { force: 'also when another live session has it (only when the user says so)' } },
  [`${kind} list`]: { usage: `brain ${kind} list`, flags: LIST },
  [`${kind} show`]: { usage: `brain ${kind} show "<name>"`, flags: SHOW },
  [`${kind} move`]: { usage: `brain ${kind} move "<name>" <todo|in-progress|completed|discarded> (any card of a board; a note that is not a ${kind} moves its card only; what its state says: brain note status "<name>" "<text>")`, flags: COMMIT },
  [`${kind} done`]: { usage: `brain ${kind} done "<name>"`, flags: { ...COMMIT, ...LEFT } },
  [`${kind} discard`]: { usage: `brain ${kind} discard "<name>"`, flags: { ...COMMIT, reason: '<text> why (a Log line)' } },
  [`${kind} stage`]: { usage: `brain ${kind} stage "<name>" <written|built|tested|live> (how far the work is proven)`, flags: { proof: '<text> what shows it: a test run, a screenshot, who tried it (needed for tested and live)', component: '<name> of a card with several destinations', env: '<name> the environment (may be left out when the component has one)', revision: '<name> what the proof is of: a build, a commit' } },
  [`${kind} destinations`]: { usage: `brain ${kind} destinations "<name>" [<component>@<environment> …] (alone: how far each is proven; with two or more: where the work of this card goes)`, flags: {} },
  [`${kind} block`]: { usage: `brain ${kind} block "<name>"`, flags: {} },
  [`${kind} unblock`]: { usage: `brain ${kind} unblock "<name>"`, flags: {} },
  [`${kind} delete`]: { usage: `brain ${kind} delete "<name>" --yes (moves it to the archive)`, flags: { yes: 'confirm' } },
  [`${kind} sync`]: { usage: `brain ${kind} sync (board → notes)`, flags: { 'dry-run': 'print every change with its board and line, write nothing', project: '<project> only its changes (with --dry-run)', expect: '<id> only if it would still do what the preview with that id said' } },
});

const RELATIONS = { 'depends-on': '<b>', 'used-by': '<b>', 'source-of': '<b>', 'built-from': '<b>', related: '<b>' };

const FLAGS = {
  ...item('task'),
  ...item('issue'),
  'feature add': { usage: 'brain feature add "<title>"', flags: { lifecycle: '<proposed|available|retired> (default proposed)', project: ADD.project, 'dry-run': ADD['dry-run'] } },
  'feature list': { usage: 'brain search "<text>" --type feature (features have no list)', flags: {} },
  init: {
    usage: 'brain init [<workspace>]',
    flags: {
      path: '<dir> the folder to map (default: cwd)', plan: 'print the plan as JSON, change nothing', here: 'only this project (project mode)',
      'config-here': 'keep the configuration in the folder', vault: '<dir> where the vault goes', language: '<code> the notes\' language',
      'git-mode': '<per-workspace|single|none|host>', identity: '<detected|global> git identity of the vault', quick: 'the defaults, no questions (the language is the system\'s)',
    },
  },
  attach: { usage: 'brain attach <workspace> (this chat only)', flags: {} },
  detach: { usage: 'brain detach', flags: {} },
  'workspace add': { usage: 'brain workspace add <name>', flags: { path: '<dir> a folder of the workspace (repeatable)', vault: '<dir>', language: '<code>', board: '<file> the board, relative to the vault' } },
  'workspace list': { usage: 'brain workspace list', flags: {} },
  'workspace map': { usage: 'brain workspace map <dir> <name>', flags: {} },
  'workspace ignore': { usage: 'brain workspace ignore <dir>', flags: {} },
  'workspace attention': { usage: 'brain workspace attention <name>', flags: { 'feed-dir': '<dir> where the feed is written', 'remote-ttl': '<hours> how often GitHub is asked', 'no-feed': 'write no feed' } },
  'workspace notices': { usage: 'brain workspace notices <name> (what health and status leave out; with no option, what is set)', flags: { 'skip-orphans': '<folder> of the vault whose notes are never called orphans (repeatable; replaces the list; none empties it)', repos: '<on|off> the line of status about repos without a hub' } },
  'secret set': { usage: 'brain secret set KEY value', flags: {} },
  'secret get': { usage: 'brain secret get KEY', flags: {} },
  'secret list': { usage: 'brain secret list', flags: {} },
  'idea add': { usage: 'brain idea add "<text>"', flags: { project: ADD.project } },
  'idea list': { usage: 'brain idea list', flags: { project: LIST.project, open: 'only open ideas', limit: '<n> (default 20)' } },
  'idea promote': { usage: 'brain idea promote <id> --to "<task name>"', flags: { to: '<name> the task it became' } },
  'idea discard': { usage: 'brain idea discard <id>', flags: {} },
  'project add': { usage: 'brain project add <project>', flags: { summary: '<text> one line for the hub' } },
  'project list': { usage: 'brain project list', flags: {} },
  'project relate': { usage: 'brain project relate <a> --depends-on|--used-by|--source-of|--built-from|--related <b>', flags: { ...RELATIONS, remove: 'remove the relation' } },
  'project playbook': { usage: 'brain project playbook <project> "<playbook>"', flags: { remove: 'unlink it' } },
  'project waive': { usage: 'brain project waive <project> <id|id@unit|"[[Playbook]]">', flags: { remove: 'take the waiver back' } },
  'project rename': { usage: 'brain project rename <project> <new name>', flags: { 'dry-run': 'print the moves, change nothing' } },
  'project split': { usage: 'brain project split <project> (a board of its own)', flags: {} },
  'project merge': { usage: 'brain project merge <project> (back to the main board)', flags: {} },
  'board setup': {
    usage: 'brain board setup (cards from now on are written for others too: title as alias, date of the last lane change)',
    flags: {
      title: '<text> the page\'s title', lang: '<code> the language of the page\'s own words (default: the vault\'s; en and it exist)', accent: '<#rrggbb> the page\'s colour',
      'done-max': '<n> done cards shown before "Show all" (default 12)', 'stale-days': '<n> in progress without news for n days (default 14)',
      'skip-column': '<column> never published (repeatable; with Discarded, unless none is given too; the Kanban archive never is)', 'skip-tag': '<tag> cards with it are never published (repeatable; replaces the list; internal always is in it)',
      'lint-word': '<word> a word lint reports (repeatable; replaces the list; none empties a list)', off: 'back to plain cards and no reminders; what must not go out is kept'
    },
  },
  'board html': { usage: 'brain board html (one page with the cards others may see, of the cwd\'s project; elsewhere say which, or --all)', flags: { project: '<project> only its cards', all: 'the cards of every project', title: '<text> the page\'s title, remembered', out: '<file or folder> (default .brain/public-board[-<project>].html in the vault)' } },
  'board lint': { usage: 'brain board lint (cards of the page with hashes, paths, emails, your words, no alias or date)', flags: { project: '<project> only its cards', all: 'the cards of every project' } },
  'board diff': { usage: 'brain board diff (what would change for the readers of the published page; writes nothing)', flags: { target: '<name> which published page, when there are several', project: '<project> only its cards', all: 'the cards of every project' } },
  'board published': { usage: 'brain board published --slug <slug> --version <version> (the last page made is live there)', flags: { target: '<name> where: artifact (default), site, or a name of yours', slug: '<slug> the page\'s id there', version: '<version> the version the publish returned (artifact)', url: '<url> its address', project: '<project> whose page', all: 'the page of every project', forget: 'the page is gone (from --target, else from everywhere): the next publish makes a new one' } },
  'postmortem add': { usage: 'brain postmortem add "<title>"', flags: { project: ADD.project } },
  bootstrap: { usage: 'brain bootstrap', flags: { 'dry-run': 'print the plan, change nothing' } },
  plugins: { usage: 'brain plugins [<id> …]', flags: { 'dry-run': 'print what would be installed' } },
  check: { usage: 'brain check [<project>]', flags: { project: '<project>' } },
  health: { usage: 'brain health', flags: { visibility: 'only this: do context, search, indexes, boards, public board and git agree on which notes may be seen (counts and reasons, no names; writes nothing)', fix: 'fix what can be fixed safely', days: '<n> in progress untouched for n days' } },
  recap: { usage: 'brain recap', flags: { day: 'one day', week: 'one week', month: 'one month', date: '<YYYY-MM-DD> the period around this date', project: '<project> only this project (its closed and open work, no sessions)', 'by-session': 'who did what: states, log, cards, reports and hand-offs of each session', since: '<YYYY-MM-DD|tag|sha> from then to today, with the commits of the project repo and the notes changed', audience: '<who> a line on how to write it for them (players, a client, another team)', 'max-chars': SHOW['max-chars'] } },
  adopt: { usage: 'brain adopt <vault dir> --as <workspace>', flags: { as: '<workspace>', apply: 'do it (default: dry run)', language: '<code>' } },
  index: { usage: 'brain index', flags: { plan: 'count what would go to the archive and what does not add up, write nothing' } },
  commit: { usage: 'brain commit -m "<message>" [<note or path> …] (this session\'s work and what no session claims; with notes or paths, only those)', flags: { m: '<message>', message: '<message>', all: 'the work of the other sessions too', 'dry-run': 'print each changed file, taken or left, and why; needs no message and writes nothing', ...WORDS_OK } },
  context: { usage: 'brain context', flags: { project: ADD.project } },
  show: { usage: 'brain show "<name>"', flags: SHOW },
  wrap: { usage: 'brain wrap "<card>" (what it still misses before you leave it, with the command for each; writes nothing)', flags: { project: '<project> the card of this project' } },
  resume: { usage: 'brain resume "<card>" (to go back to it: state, first open box, last proof, who holds it, and the hand-offs and checkpoint lines that link it; it does not take the card)', flags: { project: '<project> it must be of this project', 'max-chars': '<n> cut the texts to stay within (default 1800)' } },
  search: { usage: 'brain search "<text>"', flags: { project: LIST.project, type: '<task|issue|feature|…> only this type', limit: '<n>', archive: 'search the archive too', explain: 'where each result matched, its line, and what the excerpt leaves out' } },
  checkpoint: { usage: 'brain checkpoint --status … --next … --open … --log … | --facts … | --ask "<question>"', flags: { facts: '<text> what this session must still know after a compaction (paths, live commits, rules in force; replaces the previous; none clears); <topic>=<text> changes only that topic (repeatable; <topic>=none clears it)', 'facts-file': '<path> the facts from a file', status: '<text>', next: '<text>', open: '<text>', log: '<text> one log line (repeatable)', receipt: 'read the section back: which fields changed, which were the same, how many log lines were added', ask: '<question> queue it for the user', project: ADD.project } },
  attention: { usage: 'brain attention [snooze <id> | done <id>]', flags: { for: '<user|agent> only what the user decides or does, or what an agent can go on with', refresh: 'compute the queue again', remote: 'ask GitHub now', quiet: 'print nothing', 'new-since': '<YYYY-MM-DD> only what was first seen from that day (from the queue as it is, nothing computed)', project: '<project> only its items (with --new-since)' } },
  'attention snooze': { usage: 'brain attention snooze <id>', flags: { until: '<YYYY-MM-DD> (default tomorrow)' } },
  'attention done': { usage: 'brain attention done <id> (a question was answered)', flags: {} },
  status: { usage: 'brain status', flags: { explain: 'which configuration, workspace, project and folder a command here writes to, and why (reads only)' } },
  audit: { usage: 'brain audit (status notes with ❌ 🟡 ❓ or open TODOs, oldest first, with repo hints)', flags: { project: LIST.project, days: '<n> only notes not updated for n days', max: '<n> at most n notes (default 30)' } },
  'report add': { usage: 'brain report add "<title>" (what a session did, with the lines still to distil)', flags: { ...TEXT, distil: '"<lesson>[ → <destination>]" a line to distil later (repeatable); the destination is a [[link]], a file, a note or a distil --target', project: ADD.project, ...TEMPLATE } },
  'report list': { usage: 'brain report list', flags: { undistilled: 'only the ones still to distil', project: LIST.project } },
  'report mark': { usage: 'brain report mark "<report>" ["<line>"] (ticks one line to distil, or all; with none left the report is distilled)', flags: {} },
  'hand-off add': { usage: 'brain hand-off add "<title>" (work left to another session, which sees it when it starts)', flags: { ...TEXT, to: '<who> free text', project: ADD.project, ...TEMPLATE } },
  'hand-off list': { usage: 'brain hand-off list', flags: { all: 'the answered ones too', project: LIST.project } },
  'hand-off accept': { usage: 'brain hand-off accept "<name>" (this session does it; the others see who has it)', flags: { task: '<card> taken with it, both or neither', force: 'also when another live session has it (only when the user says so)' } },
  'hand-off release': { usage: 'brain hand-off release "<name>" (open for the others again, its history kept; its card is nobody\'s)', flags: { force: 'also when another live session has it (only when the user says so)' } },
  'hand-off done': { usage: 'brain hand-off done "<name>" --answer "<what was done>"', flags: { answer: '<text> kept in the note', force: 'also when another live session has it (only when the user says so)' } },
  'switch add': { usage: 'brain switch add "<what>" | --file <path> (ready but still off, or a value that is only a placeholder)', flags: { ...FILE, 'dry-run': 'print what would be added, write nothing', decides: '<who> who turns it on', placeholder: 'a value to replace before a release: brain check counts them', project: ADD.project } },
  'switch list': { usage: 'brain switch list', flags: { all: 'the closed ones too', placeholders: 'only placeholders', project: LIST.project } },
  'switch done': { usage: 'brain switch done <number or text> (it is on, or replaced)', flags: { note: '<text>' } },
  'rule add': { usage: 'brain rule add "<what must stay true>"', flags: { check: '<command or steps> how to see it; the brain never runs it', link: '"<node> -> <node>" a connection of the project graph that must stay: brain check fails without it', project: ADD.project } },
  'rule list': { usage: 'brain rule list', flags: { due: 'only the ones nobody checked for 90 days', all: 'the retired ones too', project: LIST.project } },
  'rule verify': { usage: 'brain rule verify <number or text> --proof "<what shows it>"', flags: { proof: '<text> what you saw' } },
  'rule done': { usage: 'brain rule done <number or text> (it does not hold any more)', flags: { note: '<text> why' } },
  'graph setup': { usage: 'brain graph setup --reader "<command>" (alone: the settings; the command is run by build in the folder and prints { nodes, edges } as JSON; only when the user asks)', flags: { reader: '<command>', dir: '<folder> where it runs (default: the repo of the cwd)', start: '<id or kind> what is there from the beginning (repeatable; none empties it)', 'all-of': '<kind> nodes that need all their inputs, not one (repeatable)', end: '<id or kind> what nobody has to ask for (repeatable)', remove: 'forget the settings', project: ADD.project } },
  'graph build': { usage: 'brain graph build (reads the project again; the builds before are kept to compare)', flags: { project: ADD.project } },
  'graph why': { usage: 'brain graph why "<node>" (what it comes from and what asks for it, with file and line)', flags: { project: ADD.project } },
  'graph impact': { usage: 'brain graph impact "<node>" (what to check when it changes: what comes from it, with the way there, its rules, open cards and questions; from the last build)', flags: { depth: '<n> how far (default 3, at most 10)', project: ADD.project } },
  'graph path': { usage: 'brain graph path "<node>" "<node>" (the shortest way)', flags: { project: ADD.project } },
  'graph holes': { usage: 'brain graph holes (asked for but never reachable; reachable but of no use)', flags: { project: ADD.project } },
  'graph diff': { usage: 'brain graph diff [<commit>] (against the build before, or the one made at that commit)', flags: { project: ADD.project } },
  'graph near': { usage: 'brain graph near "<node>" (its neighbourhood, as Mermaid)', flags: { depth: '<n> how far (default 1, at most 5)', project: ADD.project } },
  'graph page': { usage: 'brain graph page (one HTML file to search it)', flags: { out: '<file or folder> (default .brain/graph-<project>.html in the vault)', project: ADD.project } },
  sessions: { usage: 'brain sessions (who works on what: cards taken or written, since when, last sign of life)', flags: { all: 'also the sessions silent for over a day and the ones that wrote nothing' } },
  launcher: { usage: 'brain launcher [<folder of your PATH>] (a short `brain` command that survives updates; only when the user asks)', flags: { remove: 'take it away' } },
  'question add': { usage: 'brain question add "<question>" | --file <path> --to <group> (for another team or person, not for the user)', flags: { ...FILE, 'dry-run': 'print what would be added, write nothing', to: '<group> who answers it', topic: '<text> groups it in the export', urgent: 'first in the export', about: '<node id>.<value> of the project graph: kept with its value now, and compared later', project: ADD.project } },
  'question list': { usage: 'brain question list', flags: { to: '<group> only this group', all: 'closed questions too, with their status', match: '<text> only the ones with it', older: '<days> only the ones open for that long' } },
  'question export': { usage: 'brain question export --to <group> (markdown to send, no vault links)', flags: { to: '<group>', out: '<file|folder/> write it to this file; a folder gets a new dated file each time', top: '<n> only the n to ask first: urgent, about something that is off, oldest', ...WORDS_OK } },
  'question import': { usage: 'brain question import <filled export> --to <group> (answers back into the questions note)', flags: { to: '<group>', 'dry-run': 'print what would change' } },
  'question done': { usage: 'brain question done <number or text> --to <group> (closes it; on a closed one, changes its status or answer)', flags: { to: '<group>', answer: '<text> the answer, kept next to it', status: '<answered|superseded|changes-released> (default answered)' } },
  'note add': { usage: 'brain note add "<title>" --template <name>', flags: { ...TEMPLATE, project: ADD.project } },
  'note append': { usage: 'brain note append "<note>" --section "<heading>" --text "<markdown>" (a missing section is created at the end)', flags: { section: '<heading>', text: '<markdown>', 'text-file': '<path> the text from a file (long or multi-line text)' } },
  'note tick': { usage: 'brain note tick "<note>" "<checkbox text>" (the one open checkbox containing the text)', flags: { section: '<heading> only in this section' } },
  'note verify': { usage: 'brain note verify "<note>" "<line text>" --proof "<proof>" (appends " — verified <date>: <proof>")', flags: { proof: '<text> what shows it: a commit, a test, a file' } },
  'note claim': { usage: 'brain note claim "<note>" --agent <id> (other agents cannot write it through the CLI)', flags: { minutes: '<n> how long (default 120)' } },
  'note release': { usage: 'brain note release "<note>" --agent <id>', flags: {} },
  claim: { usage: 'brain claim <resource> [<resource>…] (a shared resource: build machine, upload, test device; every session sees it)', flags: { until: '<done|HH:MM|<n>m|<n>h> how long (default done: until released, at most 24h)', note: '<text> what it is for' } },
  live: { usage: 'brain live (what is live now: the last version of each component)', flags: { project: '<project> only this project' } },
  'live add': { usage: 'brain live add <component>@<version> (it is out now; a step back to an old version is one more line)', flags: { commit: '<sha> what it was made from (repeatable)', cards: '<card> the work that came out with it (repeatable)', on: '<place> where, when there are several (test, production)', note: '<text>', project: ADD.project } },
  'live off': { usage: 'brain live off <component> (it is not there any more; its lines stay in the note)', flags: { on: '<place> only there', note: '<text> why', project: '<project> only this project' } },
  'live list': { usage: 'brain live list (every release, the oldest first)', flags: { project: '<project> only this project' } },
  'number next': { usage: 'brain number next <series> (the next free number; it takes nothing)', flags: {} },
  'number take': { usage: 'brain number take <series> [<n>|<from>-<to>] --for "<card or what>" (without a number, the next; exit 9: taken)', flags: { for: '<card or text> what they are for', count: '<n> how many, from the next one (default 1)', project: ADD.project } },
  'number free': { usage: 'brain number free <series> <n>|<from>-<to> (gives a whole entry back)', flags: { note: '<text> why' } },
  'number list': { usage: 'brain number list [<series>]', flags: {} },
  'keep-out add': { usage: 'brain keep-out add "<words>" … (words that must not get out; "abc*" also at the start of a longer one; kept on this machine only)', flags: { workspaces: 'also the names of the other workspaces' } },
  'keep-out remove': { usage: 'brain keep-out remove "<words>" …', flags: { workspaces: 'the names of the other workspaces may pass' } },
  'keep-out list': { usage: 'brain keep-out list', flags: {} },
  'keep-out check': { usage: 'brain keep-out check [<folder of a repo>] (what is not pushed yet, messages and tags too, and this machine\'s home folder; exit 5: something was found)', flags: { since: '<ref> the commits after it', all: 'the whole history, old copies kept by git too' } },
  release: { usage: 'brain release <resource> [<resource>…]', flags: { force: 'free a resource another session holds (only when the user says so)' } },
  distil: { usage: 'brain distil "<lesson>" (possible duplicates and where it can go: repo, agent memory, vault, this machine, your own; and who is writing there now; it writes no lesson)', flags: { reports: 'instead of a lesson: every line still to distil in the reports, by destination', project: LIST.project, 'text-file': '<path> one lesson per line', target: '<name> add or change a destination of yours (with --path and --when), or list them when given alone with no lesson', path: '<folder or file> where that destination is (the source, not an installed copy)', when: '<text> which lessons go there', all: 'the destination is for every workspace', forget: 'remove the destination' } },
  'step start': { usage: 'brain step start "<name>" (a step of this session: build, upload, test run; the running one ends)', flags: {} },
  'step end': { usage: 'brain step end (ends the running step)', flags: {} },
  timeline: { usage: 'brain timeline (the steps of this session with durations and checkpoint lines, then the steps by time)', flags: { since: '<YYYY-MM-DD|<n>m|<n>h|<n>d> from when (default today)', all: 'the steps of every session' } },
  claims: { usage: 'brain claims (the resources and notes held now)', flags: {} },
  'note claims': { usage: 'brain note claims (the claims held now)', flags: {} },
  'note replace': { usage: 'brain note replace "<note>" --old "<text>" --new "<text>" (only when the old text is there once; --new= takes it away)', flags: { old: '<text>', new: '<text>' } },
  'note status': { usage: 'brain note status "<task or issue>" "<text>" (replaces its state, in the section the note has for it)', flags: {} },
};

const GROUPS = {};
for (const k of Object.keys(FLAGS)) {
  const [g, s] = k.split(' ');
  if (s) (GROUPS[g] = GROUPS[g] || []).push(s);
}
// `feature` has one subcommand of its own and shares nothing else
const COMMANDS = [...new Set(Object.keys(FLAGS).map((k) => k.split(' ')[0]))];

const keyOf = (cmd, sub) => (GROUPS[cmd] && sub && FLAGS[`${cmd} ${sub}`] ? `${cmd} ${sub}` : FLAGS[cmd] ? cmd : null);

class UsageError extends Error {}

// Throws for a flag the command does not take. Unknown commands and subcommands are the caller's error.
// Whether a flag takes a text in this command, even if it is a yes or no in another (`checkpoint --open`, `idea list --open`).
function takesText(cmd, sub, flag) {
  const key = keyOf(cmd, sub);
  return !!key && /^</.test(FLAGS[key].flags[flag] || '');
}

function checkFlags(cmd, sub, flags) {
  const key = keyOf(cmd, sub);
  if (!key) return;
  const ok = new Set([...GLOBAL_FLAGS, ...Object.keys(FLAGS[key].flags)]);
  for (const f of Object.keys(flags)) {
    if (!ok.has(f)) throw new UsageError(`unknown flag --${f} for brain ${key}; brain ${key} --help`);
  }
}

const line = (name, help) => `  --${name}${help.startsWith('<') ? ' ' : '  '}${help}`;

function helpFor(cmd, sub) {
  const key = keyOf(cmd, sub);
  if (!key) return GROUPS[cmd] ? subcommandList(cmd) : commandList();
  const e = FLAGS[key];
  const own = Object.entries(e.flags).map(([n, h]) => line(n, h));
  return [`usage: ${e.usage}`, ...(own.length ? ['flags:', ...own] : []), 'global flags:', ...GLOBAL_FLAGS.map((n) => line(n, GLOBAL_HELP[n]))].join('\n');
}

function subcommandList(cmd) {
  return [`brain ${cmd} <subcommand>:`, ...GROUPS[cmd].map((s) => `  ${s} — ${FLAGS[`${cmd} ${s}`].usage}`), `brain ${cmd} <subcommand> --help for its flags`].join('\n');
}

function commandList() {
  const lines = ['usage: brain <command> … (brain <command> --help for its flags)'];
  for (const c of COMMANDS) lines.push(`  ${c}${GROUPS[c] ? ` ${GROUPS[c].join('|')}` : ''}`);
  return lines.join('\n');
}

module.exports = { FLAGS, GLOBAL_FLAGS, GROUPS, COMMANDS, UsageError, takesText, checkFlags, helpFor, subcommandList, commandList };

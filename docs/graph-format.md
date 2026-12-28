# Dependency graph — format

`brain graph` answers "if I touch this, what breaks?" with connections read from the files of a project, not written by hand. The plugin knows nodes, connections and reachability; what they mean is in a **reader**: a command of the project that prints the graph as JSON.

## Set it up

```
brain graph setup --project shop --reader "node tools/graph.js" --start migration --all-of page --end page
brain graph build --project shop
```

The settings stay in the configuration (`workspaces.<name>.graphs.<project>`), never in a note. When the configuration is kept in the folder, a reader that came with it is not run until `graph setup --reader` was given on this machine. `build` runs the reader with your shell in the project's folder (`--dir`, by default the repo you are in), for at most two minutes; then it is stopped with what it started.

| Option | Meaning |
|---|---|
| `--start` | ids, names or kinds that are there from the beginning; everything else must be reached from them |
| `--all-of` | kinds whose nodes need all their inputs; the others need one |
| `--end` | ids or kinds nobody has to ask for, so they are not "of no use" |

## What the reader prints

```json
{
  "nodes": [
    { "id": "users", "kind": "table", "name": "Users", "file": "db/1.sql", "line": 3, "rows": 10 }
  ],
  "edges": [
    { "from": "users", "to": "profile", "rel": "read by", "file": "web/profile.js", "line": 12 }
  ]
}
```

A connection goes from what gives to what asks: `from` is needed by, creates, unlocks or feeds `to`.

| Field | On | Meaning |
|---|---|---|
| `id` | node | required, unique |
| `kind`, `name`, `file`, `line` | node | shown; `kind` is also what the settings name |
| `start: true` | node | there from the beginning |
| `needs: "all"` or `"any"` | node | overrides `--all-of` |
| `from`, `to` | connection | required; an id with no node is reported as named but not defined |
| `rel` | connection | a few words read between the two: "creates", "read by" |
| `chance`, `count`, `file`, `line` | connection | shown |
| `on: false` | connection | switched off: it gives nothing, and a node that needs all its inputs does not wait for it |
| `sure: false` | connection | guessed from code, not read from a table: it can make a doubt, never a hole; a node reached only by guesses is a doubt |

Any other field is a value of its node or connection: `diff` compares it, and a question can be about it. Only the JSON goes to the standard output; an exit code other than 0 is a failed build, with the standard error as its reason.

## What you can ask

| Command | Answer |
|---|---|
| `graph why "<node>"` | what it comes from and what asks for it, with file and line |
| `graph impact "<node>" --depth 3` | what to check when it changes: every node that comes from it, once, with the way there, its place, rules, open cards and open questions. A way without guesses wins over a shorter one with them; what only a guess reaches is listed apart. From the last build: it runs nothing |
| `graph path "<a>" "<b>"` | the shortest way |
| `graph holes` | asked for but never reachable; ends nobody can reach; never reachable and asked for only by a guess; reachable only by a guess; reachable but of no use |
| `graph diff [<commit>]` | connections and values new, gone or changed, and nodes that can no longer be reached, against the build before or the one made at that commit |
| `graph near "<node>" --depth 2` | the neighbourhood, as Mermaid |
| `graph page` | one HTML file to search it |

The last 10 different builds, and the ones open cards were made on, are kept in `.brain/graphs/` of the vault, never committed. A build is tied to a commit only when the tracked files had no other changes.

## With the notes

- `brain task add "…" --touches <node>`: when the card is done (`task done`, not a drag on the board), what changed in that node goes in its Log.
- `brain rule add "…" --link "<a> -> <b>"`: `brain check` counts it as failed, and `graph build` says so, once that connection is gone. Without a build it can read, `brain check` lists the rule as not checked.
- `brain question add "…" --to <group> --about <node id>.<value>`: the question goes out with the value of today, and says when it is no longer that.

The graph says what is possible, not what is wise, and it knows the files only: data changed elsewhere is not in it.

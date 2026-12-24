# hunk-ask-agent

Ask a coding agent about a line of the diff, from [hunk](https://hunk.dev) 0.26+, also when hunk is
git's pager.

```
  2   -  b
  2   +  B
  +- Your note - f.txt R2 ------------------------------------+
  | ? why is this upper case now                              |
  +-----------------------------------------------------------+
    +- claude - f.txt R2 -------------------------------------+
    | The parser compares names case-sensitively since ...    |
    +---------------------------------------------------------+
```

## Use

Press `c` on a line, write the note and save it with Ctrl+S. Start it with:

| Note starts with | Asks |
|---|---|
| `?` | a copy of your latest agent session in the repository, which may know why the code is the way it is |
| `??` | the agent without that history; the answer is headed "(fresh)" |

The status row shows both while you write. Notes without them are not sent.

The answer appears under the note. To ask on, move onto it (Down), press `R` and start with `?`
again. The agent can only read and search files, and your own session is not changed. Questions and
answers are also kept for 30 days in `~/.local/state/hunk-ask`, where an answer lands if you close
hunk before it is there.

## Install

```bash
hunk extension install alexmohr/hunk-ask-agent
```

From a checkout, link the file, since hunk skips linked folders:

```bash
mkdir -p ~/.config/hunk/extensions/hunk-ask-agent
ln -s "$PWD/index.ts" ~/.config/hunk/extensions/hunk-ask-agent/index.ts
```

## Agent

It asks Claude Code. For [opencode](https://opencode.ai), copy `opencode/diff-ask.md` to
`~/.config/opencode/agents/` and set it for every repository in `~/.config/hunk/config.toml`, or
for one in its `.hunk/config.toml`, which wins:

```toml
[extension.hunk-ask-agent]
agent = "opencode" # or "claude"
```

To keep that file out of a repository you share, add `.hunk/` to its `.git/info/exclude`.

## Development

`bun install`, then `bun run check` and `bun test`.

## License

MIT, see [LICENSE](LICENSE).

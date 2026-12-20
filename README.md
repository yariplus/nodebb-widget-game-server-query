# NodeBB Widget Game-Server-Query

Adds one widget, "Game Server Query", that shows the status of a game server. Queries are made with [GameDig](https://github.com/gamedig/node-gamedig), so any game it supports can be used.

Requires NodeBB 4.14 or later.

## Setup

1. Install and activate the plugin, then rebuild and restart NodeBB.
2. Go to Admin → Extend → Widgets and drag "Game Server Query" into a widget area.
3. Pick the game type and enter the host. Port and query port are only needed when the server does not use the game's defaults.
   - **Port** is the port players connect to. GameDig also tries the game's usual query port next to it.
   - **Query Port** is the port to query, when the server answers queries on a port of its own. Only that port is queried. For TeamSpeak 3 it is the ServerQuery port.

Servers are queried from the forum once a minute, by one NodeBB process, and the widget shows the last result. A server that could not be reached, or whose last result is more than five minutes old, shows as "Server offline".

## Templates

Leave the template empty to get the default:

```
Name: {name}<br>
Address: {connect}<br>
Players: {numplayers}/{maxplayers}
```

A custom template is parsed with [benchpressjs](https://github.com/benchpressjs/benchpressjs) and gets the GameDig result as its data. Commonly used values:

| Variable | Value |
|---|---|
| `{name}` | Server name |
| `{map}` | Current map |
| `{numplayers}` / `{maxplayers}` | Player counts |
| `{connect}` | Address and port to connect to |
| `{ping}` | Query round trip in milliseconds |
| `{version}` | Server version, when the game reports one |
| `players` | List of players, each with a `name` |
| `error` | True when the server is offline or the query failed |
| `message` | Why, when `error` is true |
| `queriedAt` | When the result was fetched, in milliseconds since 1970 |

To list players:

```
{{{ each players }}}{players.name}<br>{{{ end }}}
```

To see everything a server returns, use `<pre>{data}</pre>`.

Values come from the game server, so print them with single braces, which escape HTML.

A stored result is kept under 64 KB. When a server answers with more, the `raw` data is dropped first, then players and bots from the end of their lists, and `truncated` is set. Names and error messages are cut to 512 characters.

The host must be a plain host name or IP address. A host with a port, path or user name in it is not queried.

## Translations

The default template and the widget form use the strings in `languages/en-GB/game-server-query.json`. To translate them, add the same file under another language folder, for example `languages/de/game-server-query.json`, then rebuild NodeBB. In a custom template, `{{tx(message)}}` shows the translated reason a server is offline.

## Development

```
npm install
npm run lint
npm test
```

Tests use Node's built-in test runner and stub NodeBB and GameDig, so they need no forum or game server. CI runs them on every push and pull request, and the publish workflow runs them before staging a release.

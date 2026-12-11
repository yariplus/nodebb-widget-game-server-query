# NodeBB Widget Game-Server-Query

Adds one widget, "Game Server Query", that shows the status of a game server. Queries are made with [GameDig](https://github.com/gamedig/node-gamedig), so any game it supports can be used.

Requires NodeBB 4.14 or later.

## Setup

1. Install and activate the plugin, then rebuild and restart NodeBB.
2. Go to Admin → Extend → Widgets and drag "Game Server Query" into a widget area.
3. Pick the game type and enter the host. Port and query port are only needed when the server does not use the game's defaults.

Servers are queried from the forum once a minute, and the widget shows the last result. A server that could not be reached shows as "Server offline".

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

To list players:

```
{{{ each players }}}{players.name}<br>{{{ end }}}
```

To see everything a server returns, use `<pre>{data}</pre>`.

Values come from the game server, so print them with single braces, which escape HTML.

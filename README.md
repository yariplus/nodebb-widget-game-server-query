# NodeBB Widget Game-Server-Query

Adds one widget, "Game Server Query", that shows the status of a game server. Queries are made with [GameDig](https://github.com/gamedig/node-gamedig), so most of the games it supports can be used. The form leaves out games that can't be queried:

- Discord, Farming Simulator, Hawakening, Palworld, SCP: Secret Laboratory, ShootMania and TrackMania need a login or token, and the widget has no fields for those.
- alt:V, Geneshift and Mutant Factions are found through a public list of servers that no longer exists.

Requires NodeBB 4.14 or later.

## Setup

1. Install and activate the plugin, then rebuild and restart NodeBB.
2. Go to Admin → Extend → Widgets, choose "Game Server Query" in the list of available widgets, and drag it into a widget area.
3. Pick the game type and enter the host. Port and query port are only needed when the server does not use the game's defaults.
   - **Port** is the port players connect to. The game's usual query port is tried too. For a Minecraft server with an SRV record, leave it empty, like players do.
   - **Query Port** is only needed if the server doesn't use the game's usual query port, or doesn't show up with only the port. If it's set, only that port is queried. For TeamSpeak, this is the ServerQuery port. Some games don't have one and ignore it: ARK: Survival Ascended, BeamMP, Broke Protocol, Factorio, GTA V (RageMP), Minetest, Mumble, Renegade X, Renown, Squad, The Isle Evrima and Vintage Story.
4. Save the changes. The first result appears within a minute; until then the widget shows "Server offline".

Most games are queried over UDP, which GameDig only sends over IPv4. For those the server needs an IPv4 address.

GameDig 5 renamed many games. Widgets saved with version 1.1 of this plugin keep working with the old names.

One NodeBB process queries the servers once a minute, and the widget shows the latest result. A query that gets no answer is tried a second time. A server that answers only some of GameDig's requests is shown with what it did send. A server that could not be reached, or whose last result is more than five minutes old, shows as "Server offline".

Each query runs in its own short-lived Node.js process, up to four at a time. A game server's reply is read there, not in NodeBB, so a server that sends far too much data or never finishes can't slow down or crash the forum: the query process is stopped if it uses more than 300 MB of memory or runs for more than 30 seconds, and the widget shows the server as offline. Query processes don't follow HTTP redirects, so a game server can't send the forum's request to some other address.

## Templates

Leave the template empty to get the default, which looks like this in English:

```
<div class="text-break">
{{{ if error }}}
Server offline
{{{ else }}}
Name: {name}<br>
Address: {connect}<br>
Players: {numplayers}/{maxplayers}
{{{ end }}}
</div>
```

When the server is offline, only `{name}`, `{message}`, `error` and, once it has been queried, `queriedAt` have a value.

A custom template is parsed with [benchpressjs](https://github.com/benchpressjs/benchpressjs) and gets the GameDig result as its data. Commonly used values:

| Variable | Value |
|---|---|
| `{name}` | Server name, or the host if the server doesn't send a name, or "Server offline" when there is no result |
| `{map}` | Current map |
| `{numplayers}` / `{maxplayers}` | Player counts, or "?" when the server hides them or has no limit |
| `{connect}` | Address to connect to, usually with the port |
| `{ping}` | Query round trip in milliseconds, or "?" for games where GameDig doesn't measure it |
| `password` | True when the server says that it needs a password. Not every game does. |
| `{version}` | Server version, when the game reports one |
| `players` | List of players, each with a `name`. Some games send only part of it, no names or nothing, so use `{numplayers}` for the count. |
| `error` | True when the server is offline or the query failed |
| `{message}` | Why, when `error` is true, in the visitor's language |
| `queriedAt` | When the result was fetched, in milliseconds since 1970 |

To list players:

```
{{{ each players }}}{players.name}<br>{{{ end }}}
```

Names can be long and without spaces. Put them in an element with the class `text-break`, like the default does, so that they can't make the page wider than the screen.

To see everything a server returns, use `<pre>{data}</pre>`.

Values come straight from the game server, so print them with single braces, which escape HTML. Don't put them inside an attribute such as `href` or `src` either: escaping doesn't stop a server from sending a `javascript:` link.

Stored results are kept under 64 KB. If a server sends more than that, the `raw` data is dropped first, then players and bots from the end of their lists, and `truncated` is set. Names and error messages are cut off at 512 characters, and data that is nested more than 12 levels deep is left out.

The host has to be a plain host name or IP address. If it contains a port, path or user name, the server won't be queried.

## Translations

The default template and the widget form use the strings in `languages/en-GB/game-server-query.json`. To translate them, add the same file under another language folder, for example `languages/de/game-server-query.json`, then rebuild and restart NodeBB. An update of the plugin removes the file, so keep a copy, or open a pull request to add it for everyone. In a custom template, `{message}` is already translated.

## Development

```
npm install
npm run lint
npm test
```

The tests use Node's built-in test runner with a fake NodeBB and fake game servers, so you don't need a forum or game server to run them. CI runs them on every push and pull request, and the publish workflow runs them before staging a release.

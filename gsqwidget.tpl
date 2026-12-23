<div class="text-break">
{{{ if error }}}
{{tx("game-server-query:offline")}}
{{{ else }}}
{{tx("game-server-query:name")}}: {name}<br>
{{tx("game-server-query:address")}}: {connect}<br>
{{tx("game-server-query:players")}}: {numplayers}/{maxplayers}
{{{ end }}}
</div>

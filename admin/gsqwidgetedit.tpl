<div class="mb-3">
  <label class="form-label">{{tx("game-server-query:type")}}</label>
  <select class="form-select" name="type" aria-label="{{tx("game-server-query:type")}}">
    {{{ each games }}}
    <option value="{./id}">{./name} ({{{ if ./unsupported }}}{{tx("game-server-query:unsupported")}}{{{ else }}}{./protocol}{{{ end }}})</option>
    {{{ end }}}
  </select>
</div>
<div class="mb-3">
  <label class="form-label">{{tx("game-server-query:host")}}</label>
  <input class="form-control" name="host" aria-label="{{tx("game-server-query:host")}}" placeholder="{{tx("game-server-query:host-placeholder")}}" type="text" autocomplete="off" spellcheck="false">
  <p class="form-text">{{tx("game-server-query:host-help")}}</p>
</div>
<div class="row">
  <div class="col-sm-6 mb-3">
    <label class="form-label">{{tx("game-server-query:port")}}</label>
    <input class="form-control" name="port" aria-label="{{tx("game-server-query:port")}}" placeholder="{{tx("game-server-query:optional")}}" type="text" inputmode="numeric" autocomplete="off">
    <p class="form-text">{{tx("game-server-query:port-help")}}</p>
  </div>
  <div class="col-sm-6 mb-3">
    <label class="form-label">{{tx("game-server-query:port-query")}}</label>
    <input class="form-control" name="port_query" aria-label="{{tx("game-server-query:port-query")}}" placeholder="{{tx("game-server-query:optional")}}" type="text" inputmode="numeric" autocomplete="off">
    <p class="form-text">{{tx("game-server-query:port-query-help")}}</p>
  </div>
</div>
<div class="mb-3">
  <label class="form-label">{{tx("game-server-query:template")}}</label>
  <textarea rows="4" class="form-control font-monospace" name="template" aria-label="{{tx("game-server-query:template")}}" placeholder="{{tx("game-server-query:name")}}: \{name}<br>
{{tx("game-server-query:address")}}: \{connect}<br>
{{tx("game-server-query:players")}}: \{numplayers}/\{maxplayers}"></textarea>
  <p class="form-text">{{tx("game-server-query:template-help")}} {{tx("game-server-query:template-syntax")}} <a href="https://github.com/benchpressjs/benchpressjs" target="_blank" rel="noopener noreferrer">benchpressjs</a>. <code>&lt;pre&gt;\{data}&lt;/pre&gt;</code> {{tx("game-server-query:template-data-help")}}</p>
</div>

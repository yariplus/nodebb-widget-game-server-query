<div class="mb-3">
  <label class="form-label">Type</label>
  <select class="form-select" name="type">
    {{games}}
  </select>
</div>
<div class="mb-3">
  <label class="form-label">Host</label>
  <input class="form-control" name="host" placeholder="" type="text">
</div>
<div class="mb-3">
  <label class="form-label">Port</label>
  <input class="form-control" name="port" placeholder="optional" type="text">
</div>
<div class="mb-3">
  <label class="form-label">Query Port</label>
  <input class="form-control" name="port_query" placeholder="optional" type="text">
</div>
<div class="mb-3">
  <label class="form-label">Template</label>
  <textarea rows="4" class="form-control" name="template" placeholder="Name: \{name}<br>
Address: \{connect}<br>
Players: \{numplayers}/\{maxplayers}"></textarea>
  <p class="form-text">Parsed using <a href="https://github.com/benchpressjs/benchpressjs" target="_blank">benchpressjs</a>. Leave empty for the default. Use <code>&lt;pre&gt;\{data}&lt;/pre&gt;</code> to see every available variable as JSON.</p>
</div>

const fs = require("fs");
const f = "src/lib/aiProviders.ts";
let c = fs.readFileSync(f, "utf8");
let changes = 0;

function addMirror(anchor, cls) {
  if (!c.includes(anchor)) return false;
  const mirror = 'if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: false, structuredOk: false, failureClass: "' + cls + '" }).catch(() => {});';
  c = c.replace(anchor, anchor + "\n        " + mirror);
  return true;
}

// empty site
if (addMirror(
  'recordAttempt(params.config.name, model, { ok: false, structuredOk: false, latencyMs: Date.now() - startedAt });\n        errors.push(`${model}: empty response`);',
  "empty"
)) changes++;

// parse site
if (addMirror(
  'recordAttempt(params.config.name, model, { ok: false, structuredOk: false, latencyMs: Date.now() - startedAt, failureClass: "parse" });\n        errors.push(`${model}: no structured output in reply`);',
  "parse"
)) changes++;

// catch block: timeout vs transport
const catchAnchor = 'recordAttempt(params.config.name, model, { ok: false, structuredOk: false, latencyMs: Date.now() - startedAt, failureClass: isTimeout ? "timeout" : "transport" });';
if (addMirror(catchAnchor.replace("structuredOk: false, ", ""), isTimeoutExpr())) {}

function isTimeoutExpr() {
  return "";
}

fs.writeFileSync(f, c);
console.log("changes:", changes);

const fs = require("fs");
const f = "src/lib/aiProviders.ts";
let c = fs.readFileSync(f, "utf8");
c = c.replace(
  'import { selectChain, recordAttempt } from "./modelRouter";',
  'import { selectChain, recordAttempt } from "./modelRouter";\nimport { durableConfigured, durableRecordAttempt } from "./durableStorage";'
);
const okLine = "recordAttempt(params.config.name, model, { ok: true, structuredOk: true, latencyMs: Date.now() - startedAt });";
c = c.replace(okLine, okLine + "\n      if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: true, structuredOk: true, latencyMs: Date.now() - startedAt }).catch(() => {});");

// http failure (multi-line object)
c = c.replace(
  /recordAttempt\(params\.config\.name, model, \{\n          ok: false,\n          latencyMs: Date\.now\(\) - startedAt,\n        \}\);/,
  `recordAttempt(params.config.name, model, { ok: false, latencyMs: Date.now() - startedAt, failureClass: "http" });\n        if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: false, failureClass: "http", structuredOk: false }).catch(() => {});`
);

// empty response
c = c.replace(
  /recordAttempt\(params\.config\.name, model, \{ ok: false, structuredOk: false, latencyMs: Date\.now\(\) - startedAt \}\);\n        errors\.push\(`\$\{model\}: empty response`\);/,
  `recordAttempt(params.config.name, model, { ok: false, structuredOk: false, latencyMs: Date.now() - startedAt, failureClass: "empty" });\n        if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: false, structuredOk: false, failureClass: "empty" }).catch(() => {});\n        errors.push(\`\${model}: empty response\`);`
);

// parse failure
c = c.replace(
  /recordAttempt\(params\.config\.name, model, \{ ok: false, structuredOk: false, latencyMs: Date\.now\(\) - startedAt \}\);\n        errors\.push\(`\$\{model\}: no structured output in reply`\);/,
  `recordAttempt(params.config.name, model, { ok: false, structuredOk: false, latencyMs: Date.now() - startedAt, failureClass: "parse" });\n        if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: false, structuredOk: false, failureClass: "parse" }).catch(() => {});\n        errors.push(\`\${model}: no structured output in reply\`);`
);

// catch block: timeout vs transport
c = c.replace(
  /recordAttempt\(params\.config\.name, model, \{ ok: false, latencyMs: Date\.now\(\) - startedAt \}\);/,
  `const fc = isTimeout ? "timeout" : "transport";\n      recordAttempt(params.config.name, model, { ok: false, latencyMs: Date.now() - startedAt, failureClass: fc });\n      if (durableConfigured()) void durableRecordAttempt(params.config.name, model, { ok: false, structuredOk: false, failureClass: fc }).catch(() => {});`
);

fs.writeFileSync(f, c);
console.log("http:", c.includes('failureClass: "http"'));
console.log("empty:", c.includes('failureClass: "empty"'));
console.log("parse:", c.includes('failureClass: "parse"'));
console.log("imports:", c.includes("durableConfigured"));

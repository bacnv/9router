// Codex-specific tool JSON Schema compatibility.
//
// `https://chatgpt.com/backend-api/codex/responses` rejects certain valid JSON
// Schema keywords/patterns:
// - `pattern` values using Unicode property escapes (`\p{...}` / `\P{...}`),
//   which fail Codex's regex engine with 400 Invalid schema ... is not a 'regex'
// - `pattern` values using lookahead or lookbehind (#6040)
// - `uniqueItems`, which Codex's schema validator rejects
//
// The request is deterministically malformed for this provider, so every
// account fails identically and the combo pays a full failover before landing
// somewhere that accepts it (#3922).
//
// The same validator implements only a subset of JSON Schema keywords. A tool
// whose `parameters` carries `propertyNames` answers
//
//   400 Invalid schema for 'tools[2].parameters': Unimplemented keys:
//       ["propertyNames"]. Compilation limits apply to all strict schemas…
//   code: invalid_json_schema
//
// which is fatal on every Codex account, so the combo pays a full failover for
// a request this provider can never accept. Dropping the keyword loosens the
// constraint; it never changes the schema's structure.
//
// Scope guardrail (#3667): this is NOT a global schema sanitizer. Providers
// that do support `\p{...}` keep the constraint untouched — the strip runs only
// on the Codex dispatch path. Within it, only constraints Codex has actually
// been observed to reject are removed: `pattern` strings containing a property
// escape or lookahead/lookbehind, `uniqueItems`, and the `propertyNames`
// keyword. Everything else (including valid patterns, `default`/`enum` data, and
// map keys) passes through byte-identical. Add to UNSUPPORTED_KEYWORDS only with
// a captured 400 in hand.

// `\p{...}` / `\P{...}` with an odd number of preceding backslashes — an even
// count means the backslash itself is escaped, so `\\p{Cc}` is a literal "p".
const UNICODE_PROPERTY_ESCAPE = /(^|[^\\])(\\\\)*\\[pP]\{/;

// JSON Schema keywords Codex's strict-schema compiler reports as unimplemented.
// Verified against a live 400: `Unimplemented keys: ["propertyNames"]`.
const UNSUPPORTED_KEYWORDS = new Set(["propertyNames"]);

export function hasUnicodePropertyEscape(pattern) {
  return typeof pattern === "string" && UNICODE_PROPERTY_ESCAPE.test(pattern);
}

function hasLookaround(pattern) {
  if (typeof pattern !== "string") return false;
  let inCharacterClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "\\") {
      i++;
    } else if (inCharacterClass) {
      if (char === "]") inCharacterClass = false;
    } else if (char === "[") {
      inCharacterClass = true;
    } else if (char === "(" && /^\(\?<?[=!]/.test(pattern.slice(i, i + 4))) {
      return true;
    }
  }
  return false;
}

// Copy-on-write walk: returns the original reference when nothing changed, so
// untouched schemas keep object identity and callers can cheaply detect a no-op.
// `properties`, `$defs`, and `definitions` are schema maps whose keys are
// arbitrary names (which may themselves be "pattern" or "uniqueItems") and must
// not be read as schema keywords; `default` and `enum` hold literal data and are
// preserved verbatim without recursion. Every other key recurses as a schema node.
function stripNode(node, stats) {
  if (Array.isArray(node)) {
    let changed = false;
    const next = node.map((item) => {
      const cleaned = stripNode(item, stats);
      if (cleaned !== item) changed = true;
      return cleaned;
    });
    return changed ? next : node;
  }
  if (!node || typeof node !== "object") return node;

  let changed = false;
  const next = {};
  for (const [key, value] of Object.entries(node)) {
    if ((key === "pattern" && (hasUnicodePropertyEscape(value) || hasLookaround(value))) || key === "uniqueItems") {
      stats.removed++;
      changed = true;
      continue;
    }
    if (UNSUPPORTED_KEYWORDS.has(key)) {
      stats.removed++;
      changed = true;
      continue;
    }
    if ((key === "properties" || key === "$defs" || key === "definitions") && value && typeof value === "object" && !Array.isArray(value)) {
      let mapChanged = false;
      const mapped = {};
      for (const [entryKey, entrySchema] of Object.entries(value)) {
        const cleaned = stripNode(entrySchema, stats);
        if (cleaned !== entrySchema) mapChanged = true;
        mapped[entryKey] = cleaned;
      }
      if (mapChanged) changed = true;
      next[key] = mapChanged ? mapped : value;
      continue;
    }
    if (key === "default" || key === "enum") {
      next[key] = value;
      continue;
    }
    const cleaned = stripNode(value, stats);
    if (cleaned !== value) changed = true;
    next[key] = cleaned;
  }
  return changed ? next : node;
}

// Remove the unsupported constraints Codex's validator rejects — `pattern`
// strings carrying `\p{...}` or lookaround, `uniqueItems`, and
// UNSUPPORTED_KEYWORDS — while preserving schema maps and literal data.
// Returns the same reference when the schema is already compatible.
export function stripCodexUnsupportedPatterns(schema, stats = { removed: 0 }) {
  return stripNode(schema, stats);
}

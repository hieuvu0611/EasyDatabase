type Token = { word: string; depth: number };

// Keep nesting information so a WHERE in a subquery cannot protect its parent DML.
function sqlTokens(sql: string, mysql: boolean, backslashEscapes: boolean): Token[] {
  const tokens: Token[] = [];
  let depth = 0;
  for (let i = 0; i < sql.length;) {
    const rest = sql.slice(i);
    if ((rest.startsWith("--") && (!mysql || rest.length === 2 || /\s/.test(rest[2]))) || (mysql && rest.startsWith("#"))) {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end + 1;
    } else if (rest.startsWith("/*!")) {
      const end = sql.indexOf("*/", i + 3);
      const body = sql.slice(i + 3, end < 0 ? sql.length : end);
      tokens.push(...sqlTokens(body.replace(/^\d+\s*/, ""), mysql, backslashEscapes).map((token) => ({ ...token, depth: token.depth + depth })));
      i = end < 0 ? sql.length : end + 2;
    } else if (rest.startsWith("/*")) {
      let nesting = 1;
      i += 2;
      while (i < sql.length && nesting) {
        if (sql.startsWith("/*", i)) { nesting++; i += 2; }
        else if (sql.startsWith("*/", i)) { nesting--; i += 2; }
        else i++;
      }
    } else if (sql[i] === "'" || sql[i] === '"' || sql[i] === "`" || sql[i] === "[") {
      const quote = sql[i] === "[" ? "]" : sql[i];
      i++;
      while (i < sql.length) {
        if (sql[i] === "\\" && quote !== "]" && backslashEscapes) { i += 2; continue; }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
    } else if (sql[i] === "$" && /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.test(rest)) {
      const tag = rest.match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/)![0];
      const end = sql.indexOf(tag, i + tag.length);
      i = end < 0 ? sql.length : end + tag.length;
    } else if (sql[i] === ";") { tokens.push({ word: ";", depth: 0 }); depth = 0; i++; }
    else if (sql[i] === "(") { tokens.push({ word: "(", depth }); depth++; i++; }
    else if (sql[i] === ")") { depth = Math.max(0, depth - 1); tokens.push({ word: ")", depth }); i++; }
    else {
      const word = rest.match(/^[A-Za-z_][A-Za-z_0-9$]*/)?.[0];
      if (word) { tokens.push({ word: word.toUpperCase(), depth }); i += word.length; }
      else i++;
    }
  }
  return tokens;
}

function unsafeTokens(tokens: Token[]): "UPDATE" | "DELETE" | null {
  for (let i = 0; i < tokens.length; i++) {
    const { word, depth } = tokens[i];
    if (word !== "UPDATE" && word !== "DELETE") continue;
    const previous = tokens[i - 1];
    const beginsStatement = !previous || previous.word === ";";
    const cteBody = previous?.word === "(" && ["AS", "MATERIALIZED"].includes(tokens[i - 2]?.word);
    let statementStart = i;
    while (statementStart > 0 && tokens[statementStart - 1].word !== ";") statementStart--;
    const prefix = tokens.slice(statementStart, i);
    const explainBody = prefix[0]?.word === "EXPLAIN" && depth === 0 &&
      prefix.slice(1).every((token) => token.depth > 0 ||
        ["(", ")", "ANALYZE", "ANALYSE", "VERBOSE", "FORMAT", "JSON", "TRADITIONAL", "TREE"].includes(token.word));
    const copyBody = prefix[0]?.word === "COPY" && previous?.word === "(" && depth === 1 && prefix.length === 2;
    const preparedBody = prefix[0]?.word === "PREPARE" && previous?.word === "AS" && depth === 0;
    // A WITH statement can itself end with UPDATE/DELETE after its CTE definitions.
    let afterCte = false;
    if (previous?.word === ")" && previous.depth === depth) {
      for (let j = i - 1; j >= 0; j--) {
        const token = tokens[j];
        if (token.word === ";" || token.depth < depth) break;
        if (token.depth === depth && token.word === "WITH") { afterCte = true; break; }
      }
    }
    if (!beginsStatement && !cteBody && !afterCte && !explainBody && !copyBody && !preparedBody) continue;
    let hasWhere = false;
    for (let j = i + 1; j < tokens.length; j++) {
      const next = tokens[j];
      if (next.word === ";" || next.depth < depth || (next.depth === depth && ["RETURNING", "UPDATE", "DELETE"].includes(next.word))) break;
      if (next.depth === depth && next.word === "WHERE") { hasWhere = true; break; }
    }
    if (!hasWhere) return word;
  }
  return null;
}

export function unsafeSqlDml(sql: string, mysql = false): "UPDATE" | "DELETE" | null {
  // SQL modes differ in whether backslashes escape quotes; warn if either interpretation is unsafe.
  return unsafeTokens(sqlTokens(sql, mysql, false)) ?? unsafeTokens(sqlTokens(sql, mysql, true));
}

// Mongo's console accepts strict JSON filters. Warn on empty or unparseable filters.
export function unsafeMongoDml(query: string): "UPDATE" | "DELETE" | null {
  const match = query.replace(/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, "")
    .match(/^db\.(?:getCollection\s*\(\s*"(?:\\.|[^"\\])*"\s*\)|[^(]+)\.(updateOne|updateMany|deleteOne|deleteMany)\s*\(/);
  if (!match) return null;
  const action = match[1].startsWith("update") ? "UPDATE" : "DELETE";
  const args = query.slice(query.indexOf(match[0]) + match[0].length).trimStart();
  if (!args.startsWith("{")) return action;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < args.length; i++) {
    const char = args[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) {
      try {
        const filter: unknown = JSON.parse(args.slice(0, i + 1));
        return filter && typeof filter === "object" && Object.keys(filter).length > 0 ? null : action;
      } catch { return action; }
    }
  }
  return action;
}

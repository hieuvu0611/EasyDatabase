import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { IconButton } from "./IconButton";
import { SectionLabel } from "./SectionLabel";

export interface CodeBlockProps {
  code: string;
  language?: "sql" | "json";
  title?: ReactNode | false;
  lineNumbers?: boolean;
  maxLines?: number;
  maxHeight?: number | string;
  actions?: ReactNode;
  /** soft-wrap long lines instead of horizontal scroll */
  wrap?: boolean;
}

const COPIED_RESET_MS = 1500;
const SQL_KW = /^(select|from|where|and|or|not|null|insert|into|values|update|set|delete|create|table|alter|add|drop|index|unique|primary|key|foreign|references|on|join|left|right|inner|outer|group|by|order|limit|offset|as|is|in|default|constraint|varchar|int|integer|bigint|text|boolean|timestamp|serial|uuid|rename|column|to|begin|commit|if|exists|cascade|desc|asc|having|distinct|case|when|then|else|end)$/i;
const JSON_RE = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?)|\b(true|false|null)\b|([\s\S])/g;
const SQL_RE = /(--[^\n]*)|('(?:[^'\\]|\\.)*')|("(?:[^"\\]|\\.)*"|`[^`]*`)|\b(\d+(?:\.\d+)?)\b|([A-Za-z_][A-Za-z0-9_]*)|([\s\S])/g;

function highlight(code: string, lang?: "sql" | "json"): ReactNode[] {
  const out: ReactNode[] = [];
  let plain = "";
  let k = 0;
  const flush = () => {
    if (plain) { out.push(plain); plain = ""; }
  };
  const tok = (cls: string, s: string) => {
    flush();
    out.push(<span key={k++} className={cls}>{s}</span>);
  };
  const re = new RegExp(lang === "json" ? JSON_RE : SQL_RE);
  for (let m = re.exec(code); m; m = re.exec(code)) {
    if (lang === "json") {
      if (m[1]) { tok(m[2] ? "tk-id" : "tk-str", m[1]); if (m[2]) plain += m[2]; }
      else if (m[3]) tok("tk-num", m[3]);
      else if (m[4]) tok("tk-num", m[4]);
      else plain += m[5];
    } else if (m[1]) tok("tk-com", m[1]);
    else if (m[2]) tok("tk-str", m[2]);
    else if (m[3]) tok("tk-id", m[3]);
    else if (m[4]) tok("tk-num", m[4]);
    else if (m[5]) { if (SQL_KW.test(m[5])) tok("tk-kw", m[5]); else plain += m[5]; }
    else plain += m[6];
  }
  flush();
  return out;
}

export function CodeBlock({ code, language, title, lineNumbers, maxLines, maxHeight, actions, wrap }: CodeBlockProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const text = code || "";
  const lines = text.split("\n");
  const max = maxLines || 0;
  const clipped = max > 0 && !expanded && lines.length > max;
  const shown = clipped ? lines.slice(0, max).join("\n") : text;
  const body = lineNumbers
    ? shown.split("\n").map((ln, i) => (
        <Fragment key={i}><span className="ln">{i + 1}</span>{highlight(ln, language)}{"\n"}</Fragment>
      ))
    : highlight(shown, language);

  const copy = () => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  };

  return (
    <div className="ed-code">
      {title !== false ? (
        <div className="ed-code-head">
          <SectionLabel>{title || (language || "sql").toUpperCase()}</SectionLabel>
          {actions}
          <IconButton icon={copied ? "check" : "copy"} label={copied ? t("dsDataCopied") : t("dsDataCopy")} onClick={copy} />
        </div>
      ) : null}
      <pre style={{ maxHeight, ...(wrap ? { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } : null) }}><code>{body}</code></pre>
      {max > 0 && lines.length > max ? (
        <button type="button" className="ed-code-more" onClick={() => setExpanded(!expanded)}>
          {expanded ? t("dsDataShowLess") : t("dsDataShowMoreLines").replace("{n}", String(lines.length - max))}
        </button>
      ) : null}
    </div>
  );
}

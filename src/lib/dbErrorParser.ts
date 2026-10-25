/**
 * Database Error Parser
 * Classifies raw database driver errors into user-friendly categories and provides actionable hints
 */

export type DbErrorCategory = "auth" | "network" | "syntax" | "constraint" | "timeout" | "unknown";

export interface ParsedDbError {
  category: DbErrorCategory;
  rawMessage: string;
  userMessageKey: string;
  userMessageFallback: string;
  actionableHintKey?: string;
  actionableHintFallback?: string;
}

export function parseDbError(rawError: string, _dbType?: string): ParsedDbError {
  const raw = rawError || "";
  const lower = raw.toLowerCase();

  // 1. Authentication
  if (
    lower.includes("password authentication failed") ||
    lower.includes("access denied") ||
    lower.includes("authentication failed") ||
    lower.includes("unauthorized") ||
    lower.includes("invalid password") ||
    lower.includes("bad auth") ||
    lower.includes("sasl authentication")
  ) {
    return {
      category: "auth",
      rawMessage: raw,
      userMessageKey: "errDbAuthFailed",
      userMessageFallback: "Authentication failed. Please verify your username and password.",
      actionableHintKey: "hintCheckCredentials",
      actionableHintFallback: "Check the username, password, and database privileges.",
    };
  }

  // 2. Network / Connection
  if (
    lower.includes("connection refused") ||
    lower.includes("econnrefused") ||
    lower.includes("getaddrinfo enotfound") ||
    lower.includes("host not found") ||
    lower.includes("network unreachable") ||
    lower.includes("no route to host") ||
    lower.includes("connection reset") ||
    lower.includes("server closed the connection")
  ) {
    return {
      category: "network",
      rawMessage: raw,
      userMessageKey: "errDbConnectionRefused",
      userMessageFallback: "Unable to connect to the database server.",
      actionableHintKey: "hintCheckHostPort",
      actionableHintFallback: "Verify that the host address, port, and network/firewall settings are correct.",
    };
  }

  // 3. Syntax / Parsing
  if (
    lower.includes("syntax error") ||
    lower.includes("parse error") ||
    lower.includes("you have an error in your sql syntax") ||
    lower.includes("unexpected token") ||
    lower.includes("invalid json") ||
    lower.includes("invalid query")
  ) {
    return {
      category: "syntax",
      rawMessage: raw,
      userMessageKey: "errDbSyntaxError",
      userMessageFallback: "There is a syntax error in your query.",
      actionableHintKey: "hintReviewQuerySyntax",
      actionableHintFallback: "Review the query syntax near the highlighted position.",
    };
  }

  // 4. Constraint Violations
  if (
    lower.includes("violates unique constraint") ||
    lower.includes("duplicate key") ||
    lower.includes("duplicate entry") ||
    lower.includes("violates foreign key constraint") ||
    lower.includes("foreign key constraint fails") ||
    lower.includes("violates not-null constraint") ||
    lower.includes("cannot be null")
  ) {
    return {
      category: "constraint",
      rawMessage: raw,
      userMessageKey: "errDbConstraintViolation",
      userMessageFallback: "The operation violates a database constraint.",
      actionableHintKey: "hintCheckConstraints",
      actionableHintFallback: "Check for duplicate keys, missing foreign references, or required non-null columns.",
    };
  }

  // 5. Timeout
  if (
    lower.includes("statement timeout") ||
    lower.includes("canceling statement due to statement timeout") ||
    lower.includes("query timeout") ||
    lower.includes("lock wait timeout") ||
    lower.includes("timed out") ||
    lower.includes("execution timeout exceeded") ||
    lower.includes("etimedout")
  ) {
    return {
      category: "timeout",
      rawMessage: raw,
      userMessageKey: "errDbQueryTimeout",
      userMessageFallback: "The query timed out before completing.",
      actionableHintKey: "hintIncreaseTimeout",
      actionableHintFallback: "Consider optimizing your query or increasing the timeout setting in Preferences.",
    };
  }

  // 6. Unknown / Generic
  return {
    category: "unknown",
    rawMessage: raw,
    userMessageKey: "errDbGeneric",
    userMessageFallback: "An unexpected database error occurred.",
    actionableHintKey: "hintCheckLogs",
    actionableHintFallback: "Review the technical error details or system audit logs.",
  };
}

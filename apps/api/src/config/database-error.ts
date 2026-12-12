export const DATABASE_FAILURE_CATEGORIES = [
  "authentication",
  "dns",
  "server_selection",
  "tls",
  "network",
  "invalid_connection_string",
  "driver",
] as const;

export type DatabaseFailureCategory = (typeof DATABASE_FAILURE_CATEGORIES)[number];

export type DatabaseConnectionFailure = {
  category: DatabaseFailureCategory;
  name: string | null;
  code: string | null;
  detail: string;
};

const CATEGORY_DETAIL: Record<DatabaseFailureCategory, string> = {
  authentication: "MongoDB authentication failed.",
  dns: "MongoDB host lookup failed.",
  server_selection: "MongoDB server selection timed out.",
  tls: "MongoDB TLS handshake failed.",
  network: "MongoDB network connection failed.",
  invalid_connection_string: "The MongoDB connection string is invalid.",
  driver: "MongoDB could not be reached.",
};

const CATEGORY_RANK: Record<DatabaseFailureCategory, number> = {
  authentication: 6,
  invalid_connection_string: 5,
  dns: 4,
  tls: 3,
  network: 2,
  server_selection: 1,
  driver: 0,
};

const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,80}$/;
const SAFE_CODE = /^[A-Za-z0-9_]{1,40}$/;

type ErrorNode = {
  name: string | null;
  code: string | null;
  message: string;
};

export class DatabaseConnectionError extends Error {
  readonly failure: DatabaseConnectionFailure;

  constructor(failure: DatabaseConnectionFailure) {
    super(`Failed to connect to MongoDB: ${failure.detail}`);
    this.name = "DatabaseConnectionError";
    this.failure = failure;
  }
}

export function classifyDatabaseConnectionError(
  error: unknown,
  uri = "",
): DatabaseConnectionFailure {
  const seen = nodes(error);
  let category: DatabaseFailureCategory = "driver";
  let matched: ErrorNode | undefined;

  for (const node of seen) {
    const candidate = categoryFor(node);
    if (CATEGORY_RANK[candidate] > CATEGORY_RANK[category]) {
      category = candidate;
      matched = node;
    } else if (candidate === category && prefers(node, matched)) {
      matched = node;
    }
  }

  const name = reportedDriverName(seen, matched);
  const code = matched?.code ?? null;
  const detail = redactConnectionDetails(failureDetail(category, name, code), uri);
  return { category, name, code, detail };
}

export function connectionFailure(error: unknown, uri = ""): DatabaseConnectionFailure {
  if (error instanceof DatabaseConnectionError) return error.failure;
  return classifyDatabaseConnectionError(error, uri);
}

export function redactConnectionDetails(message: string, uri: string): string {
  const withoutExactUri = uri.length > 0 ? message.split(uri).join("[redacted]") : message;
  const withoutUris = withoutExactUri.replace(/mongodb(?:\+srv)?:\/\/\S+/gi, "[redacted]");
  const withoutUserinfo = withoutUris.replace(/[^\s/@:]{1,256}:[^\s/@]{1,256}@/g, "[redacted]@");
  const withoutAuthParams = withoutUserinfo.replace(
    /\b(authSource|authMechanism|authMechanismProperties|password|passwd|pwd|username|tlsCertificateKeyFile|tlsCertificateKeyFilePassword|sslKey|sslPass)=([^\s&]+)/gi,
    "$1=[redacted]",
  );
  return scrubFragments(withoutAuthParams, credentialFragments(uri));
}

function failureDetail(
  category: DatabaseFailureCategory,
  name: string | null,
  code: string | null,
): string {
  const parts = [CATEGORY_DETAIL[category]];
  if (name) parts.push(`Driver error: ${name}.`);
  if (code) parts.push(`Code: ${code}.`);
  return parts.join(" ");
}

function reportedDriverName(seen: ErrorNode[], matched: ErrorNode | undefined): string | null {
  if (matched?.name && isDriverName(matched.name)) return matched.name;
  const index = matched ? seen.lastIndexOf(matched) : seen.length;
  for (let position = index - 1; position >= 0; position -= 1) {
    const name = seen[position]?.name;
    if (name && isDriverName(name)) return name;
  }
  return matched?.name ?? null;
}

function isDriverName(name: string): boolean {
  return name.startsWith("Mongo");
}

function prefers(node: ErrorNode, current: ErrorNode | undefined): boolean {
  if (!current) return node.name !== null || node.code !== null;
  if (!current.code && node.code) return true;
  if (!current.name && node.name) return true;
  return false;
}

function categoryFor(node: ErrorNode): DatabaseFailureCategory {
  if (isAuthentication(node)) return "authentication";
  if (isInvalidConnectionString(node)) return "invalid_connection_string";
  if (isDns(node)) return "dns";
  if (isTls(node)) return "tls";
  if (isNetwork(node)) return "network";
  if (isServerSelection(node)) return "server_selection";
  return "driver";
}

function isAuthentication(node: ErrorNode): boolean {
  if (node.code === "18" || node.code === "13") return true;
  if (node.code === "AuthenticationFailed" || node.code === "Unauthorized") return true;
  if (node.name === "MongoMissingCredentialsError") return true;
  return /authentication failed|bad auth|auth failed/i.test(node.message);
}

function isInvalidConnectionString(node: ErrorNode): boolean {
  if (node.name === "MongoParseError") return true;
  return /invalid connection string|invalid uri|invalid scheme/i.test(node.message);
}

function isDns(node: ErrorNode): boolean {
  if (node.code === "ENOTFOUND" || node.code === "EAI_AGAIN" || node.code === "ENODATA" || node.code === "ESERVFAIL") {
    return true;
  }
  return /querySrv|queryTxt|getaddrinfo|\bENOTFOUND\b|\bEAI_AGAIN\b/i.test(node.message);
}

function isTls(node: ErrorNode): boolean {
  if (node.code?.startsWith("ERR_TLS") || node.code?.startsWith("ERR_SSL") || node.code?.startsWith("CERT_")) {
    return true;
  }
  if (node.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || node.code === "DEPTH_ZERO_SELF_SIGNED_CERT") {
    return true;
  }
  return /\bTLS\b|\bSSL\b|certificate|unable to verify|alert number/i.test(node.message);
}

function isNetwork(node: ErrorNode): boolean {
  if (node.name === "MongoNetworkError" || node.name === "MongoNetworkTimeoutError") return true;
  if (
    node.code === "ECONNREFUSED" ||
    node.code === "ECONNRESET" ||
    node.code === "ETIMEDOUT" ||
    node.code === "EHOSTUNREACH" ||
    node.code === "ENETUNREACH" ||
    node.code === "EPIPE" ||
    node.code === "ECONNABORTED"
  ) {
    return true;
  }
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|socket hang up|connection timed out/i.test(
    node.message,
  );
}

function isServerSelection(node: ErrorNode): boolean {
  if (node.name === "MongoServerSelectionError") return true;
  return /server selection timed out|ReplicaSetNoPrimary|no primary/i.test(node.message);
}

function nodes(error: unknown): ErrorNode[] {
  const found: ErrorNode[] = [];
  const seen = new Set<unknown>();
  const pending: unknown[] = [error];

  while (pending.length > 0 && found.length < 24) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as {
      name?: unknown;
      code?: unknown;
      codeName?: unknown;
      message?: unknown;
      cause?: unknown;
      reason?: unknown;
      error?: unknown;
      servers?: unknown;
    };
    found.push({
      name: safeName(record.name),
      code: safeCode(record.code) ?? safeCode(record.codeName),
      message: typeof record.message === "string" ? record.message : "",
    });
    if (record.cause) pending.push(record.cause);
    if (record.reason) pending.push(record.reason);
    if (record.error) pending.push(record.error);
    for (const server of serverValues(record.servers)) pending.push(server);
  }

  return found;
}

function serverValues(servers: unknown): unknown[] {
  if (servers instanceof Map) return [...servers.values()];
  if (servers && typeof servers === "object") return Object.values(servers as Record<string, unknown>);
  return [];
}

function safeName(value: unknown): string | null {
  return typeof value === "string" && SAFE_NAME.test(value) ? value : null;
}

function safeCode(value: unknown): string | null {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" && SAFE_CODE.test(value) ? value : null;
}

function credentialFragments(uri: string): string[] {
  const match = uri.match(/^mongodb(?:\+srv)?:\/\/([^@/]+)@/i);
  const userinfo = match?.[1] ?? "";
  const separator = userinfo.indexOf(":");
  const rawUser = separator === -1 ? userinfo : userinfo.slice(0, separator);
  const rawPassword = separator === -1 ? "" : userinfo.slice(separator + 1);
  const fragments = new Set<string>();
  const add = (value: string, minimum: number) => {
    if (value.length < minimum) return;
    fragments.add(value);
    try {
      const decoded = decodeURIComponent(value);
      if (decoded.length >= minimum) fragments.add(decoded);
    } catch {
      // The credential fragment is not percent-encoded.
    }
  };
  add(rawUser, 8);
  add(rawPassword, 4);
  return [...fragments];
}

function scrubFragments(message: string, fragments: string[]): string {
  return fragments.reduce((text, fragment) => text.split(fragment).join("[redacted]"), message);
}

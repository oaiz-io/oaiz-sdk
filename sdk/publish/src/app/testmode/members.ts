/** A team of the test organisation. */
export interface OaizTestTeam {
  id: string;
  name: string;
}

/** A member of the test organisation who can sign in to the app. */
export interface OaizTestMember {
  id: string;
  name: string;
  /** An address on `example.test`, never a real one. */
  email: string;
  /** The ids of the member's teams. */
  teams?: string[];
  /** The member's organisation role; `member` when omitted. */
  role?: "member" | "administrator" | "app_user";
  /** Optional relative path to a profile picture file under `tests/` (`.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`). */
  avatar?: string;
}

/** The grant the app has on one database or bucket. */
export type OaizTestGrant = "view" | "edit";

/** One file bucket declared in `tests/members.json` for OAIZ test mode. */
export interface OaizTestBucket {
  id: string;
  name: string;
  grant?: OaizTestGrant;
}

/**
 * `tests/members.json`: who can sign in, the app's grant on each database, and the file buckets
 * granted to the app. A database the grants leave out gets `edit`.
 */
export interface OaizTestMembers {
  teams: OaizTestTeam[];
  members: OaizTestMember[];
  grants: Record<string, OaizTestGrant>;
  buckets?: OaizTestBucket[];
  /** False answers every bucket route as an organisation without file buckets; true by default. */
  fileStore?: boolean;
}

/** The grant a database the members file names no grant for gets. */
export const defaultGrant: OaizTestGrant = "edit";

/** Reads the members file's text; `what` names the file in every error. */
export function parseMembers(text: string, what: string): OaizTestMembers {
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch (error) {
    throw new Error(`${what} is not JSON: ${(error as Error).message}`, { cause: error });
  }
  const root = object(document, what, membersShape, ["teams", "members", "grants", "buckets", "fileStore"]);
  if (root.fileStore !== undefined && typeof root.fileStore !== "boolean") {
    throw new Error(`${what} fileStore is true or false`);
  }
  const teams = array(root.teams ?? [], `${what} teams`).map((team, index) => {
    const fields = object(team, `${what} teams[${index}]`, teamShape, ["id", "name"]);
    return { id: nonEmpty(fields.id, `${what} teams[${index}].id`), name: nonEmpty(fields.name, `${what} teams[${index}].name`) };
  });
  const members = array(root.members ?? [], `${what} members`).map((member, index): OaizTestMember => {
    const where = `${what} members[${index}]`;
    const fields = object(member, where, memberShape, ["id", "name", "email", "teams", "role", "avatar"]);
    const read: OaizTestMember = {
      id: nonEmpty(fields.id, `${where}.id`),
      name: nonEmpty(fields.name, `${where}.name`),
      email: nonEmpty(fields.email, `${where}.email`),
    };
    if (fields.teams !== undefined) {
      read.teams = array(fields.teams, `${where}.teams`).map((team, at) => nonEmpty(team, `${where}.teams[${at}]`));
    }
    if (fields.role !== undefined) {
      if (fields.role !== "member" && fields.role !== "administrator" && fields.role !== "app_user") {
        throw new Error(`${where}.role is "member", "administrator" or "app_user"`);
      }
      read.role = fields.role;
    }
    if (fields.avatar !== undefined) {
      read.avatar = relativeAvatarPath(fields.avatar, `${where}.avatar`);
    }
    return read;
  });
  const grants: Record<string, OaizTestGrant> = {};
  for (const [database, grant] of Object.entries(object(root.grants ?? {}, `${what} grants`, grantsShape))) {
    if (grant !== "view" && grant !== "edit") {
      throw new Error(`${what} grants.${database} is "view" or "edit"`);
    }
    grants[database.toLowerCase()] = grant;
  }
  const buckets = array(root.buckets ?? [], `${what} buckets`).map((bucket, index): OaizTestBucket => {
    const where = `${what} buckets[${index}]`;
    const fields = object(bucket, where, bucketShape, ["id", "name", "grant"]);
    const parsed: OaizTestBucket = {
      id: nonEmpty(fields.id, `${where}.id`).toLowerCase(),
      name: nonEmpty(fields.name, `${where}.name`),
    };
    if (fields.grant !== undefined) {
      if (fields.grant !== "view" && fields.grant !== "edit") {
        throw new Error(`${where}.grant is "view" or "edit"`);
      }
      parsed.grant = fields.grant;
    }
    return parsed;
  });
  const parsed: OaizTestMembers = buckets.length > 0 ? { teams, members, grants, buckets } : { teams, members, grants };
  if (root.fileStore === false) parsed.fileStore = false;
  return parsed;
}

const teamShape = '{ "id": "<uuid>", "name": "Sales" }';
const memberShape =
  '{ "id": "<uuid>", "name": "Ada Lovelace", "email": "ada@example.test", "teams": ["<team uuid>"], "role": "member" }';
const grantsShape = '{ "<database-id>": "view" }';
const bucketShape = '{ "id": "<uuid>", "name": "contracts", "grant": "edit" }';
const membersShape = `{ "teams": [${teamShape}], "members": [${memberShape}], "grants": ${grantsShape}, "buckets": [${bucketShape}] }`;

/** shape is an example of the object, which the error shows. */
export function object(value: unknown, what: string, shape: string, fields?: string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${what} is not an object such as ${shape}`);
  }
  for (const key of Object.keys(value)) {
    if (fields !== undefined && !fields.includes(key)) throw new Error(`${what} has the unknown field ${key}`);
  }
  return value as Record<string, unknown>;
}

export function array(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} is not an array`);
  return value;
}

export function nonEmpty(value: unknown, what: string): string {
  if (typeof value !== "string" || value === "") throw new Error(`${what} is not a text`);
  return value;
}

const avatarExtensions = [".png", ".jpg", ".jpeg", ".webp", ".avif"];

function relativeAvatarPath(value: unknown, what: string): string {
  const path = nonEmpty(value, what);
  if (path.startsWith("/") || path.startsWith("\\") || path.includes("\0") || /^[a-zA-Z]:/.test(path)) {
    throw new Error(`${what} must be a relative path inside tests/`);
  }
  const segments = path.split(/[\\/]/);
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw new Error(`${what} must be a relative path inside tests/`);
  }
  const lower = path.toLowerCase();
  if (!avatarExtensions.some((ext) => lower.endsWith(ext))) {
    throw new Error(`${what} must end in .png, .jpg, .jpeg, .webp or .avif`);
  }
  return path;
}

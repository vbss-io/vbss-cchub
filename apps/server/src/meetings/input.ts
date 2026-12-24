import { cleanName } from "./names.js";
import { MeetingError, type StartMeetingInput } from "./types.js";

const MAX_TITLE = 200;
const MAX_FOCUS = 4000;
const MAX_PARTICIPANTS = 1000;
const MAX_SESSIONS = 10;
const MAX_SESSION_ID = 100;
const MAX_QUESTION = 1000;
const MAX_NAME = 60;

export type ParsedStart = Required<StartMeetingInput>;

type Json = Record<string, unknown>;

export function bodyOf(value: unknown): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MeetingError(400, "body must be an object");
  return value as Json;
}

function textField(body: Json, key: string, max: number): string {
  const value = body[key];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new MeetingError(400, `${key} must be a string`);
  if (value.length > max) throw new MeetingError(400, `${key} must have at most ${max} characters`);
  return value.trim();
}

function flagField(body: Json, key: string): boolean {
  const value = body[key];
  if (typeof value !== "boolean") throw new MeetingError(400, `${key} must be a boolean`);
  return value;
}

function sessionsField(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_SESSIONS || !value.every((item) => typeof item === "string" && item.length > 0 && item.length <= MAX_SESSION_ID)) {
    throw new MeetingError(400, `sessionIds must be a list of at most ${MAX_SESSIONS} session ids`);
  }
  return [...new Set(value as string[])];
}

export function parseStart(value: unknown): ParsedStart {
  const body = bodyOf(value);
  const workspace = textField(body, "workspace", MAX_TITLE);
  if (!workspace) throw new MeetingError(400, "workspace is required");
  const listenMe = flagField(body, "listenMe");
  const listenOthers = flagField(body, "listenOthers");
  if (!listenMe && !listenOthers) throw new MeetingError(400, "turn on the microphone, the computer audio or both");
  const focus = textField(body, "focus", MAX_FOCUS);
  const title = textField(body, "title", MAX_TITLE) || focus.split(/\r?\n/)[0]?.slice(0, 80).trim() || `${workspace} meeting`;
  const participants = textField(body, "participants", MAX_PARTICIPANTS);
  return { workspace, listenMe, listenOthers, focus, participants, title, sessionIds: sessionsField(body.sessionIds) };
}

export function parseQuestion(value: unknown): string {
  const question = textField(bodyOf(value), "question", MAX_QUESTION);
  if (!question) throw new MeetingError(400, "question is required");
  return question;
}

export function parseCardPatch(value: unknown): { pinned?: boolean; dismissed?: boolean } {
  const body = bodyOf(value);
  const patch: { pinned?: boolean; dismissed?: boolean } = {};
  if (body.pinned !== undefined) patch.pinned = flagField(body, "pinned");
  if (body.dismissed !== undefined) patch.dismissed = flagField(body, "dismissed");
  if (Object.keys(patch).length === 0) throw new MeetingError(400, "pinned or dismissed is required");
  return patch;
}

const isPersonId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 1;

export function parsePersonName(value: unknown): string {
  const { name } = bodyOf(value);
  if (typeof name !== "string") throw new MeetingError(400, "name must be a string");
  if (name.replace(/\s+/g, " ").trim().length > MAX_NAME) throw new MeetingError(400, `name must have at most ${MAX_NAME} characters`);
  return cleanName(name);
}

export function parseMerge(value: unknown): number {
  const { into } = bodyOf(value);
  if (!isPersonId(into)) throw new MeetingError(400, "into must be a person id");
  return into;
}

export function parseAssignment(value: unknown): number | "new" | null {
  const { personId } = bodyOf(value);
  if (personId !== null && personId !== "new" && !isPersonId(personId)) throw new MeetingError(400, 'personId must be a person id, "new" or null');
  return personId;
}

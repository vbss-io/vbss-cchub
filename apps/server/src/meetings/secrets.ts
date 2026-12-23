import { redact } from "../trail.js";

const MASK = "[REDACTED]";
const NAME = String.raw`[\w.-]{0,60}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|senha|credential)[\w.-]{0,60}["'\x60*]{0,3}`;
const ASSIGNED = new RegExp(String.raw`(${NAME}[ \t]*=[ \t]*)["'\x60]?[^\s"'\x60,;]{6,}`, "gi");
const LABELLED = new RegExp(String.raw`(${NAME}[ \t]*:["'\x60*]{0,3}[ \t]*)["'\x60]?(?=[^\s"'\x60,;]*[\d!@#$%^&+/=_-])[^\s"'\x60,;]{6,}`, "gi");
const PAIRED = /(\bname:[ \t]*["']?[\w.-]{0,60}(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|senha|credential)[\w.-]{0,60}["']?[ \t]*\r?\n[ \t]*value:[ \t]*)["']?[^\s"']{4,}/gi;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

export const maskSecrets = (text: string): string =>
  redact(text.replace(PRIVATE_KEY, MASK).replace(ASSIGNED, `$1${MASK}`).replace(LABELLED, `$1${MASK}`).replace(PAIRED, `$1${MASK}`)).text;

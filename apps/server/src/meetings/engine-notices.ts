import type { MeetingChannel } from "./types.js";

export function engineFailure(code: string, message: string): string {
  if (code !== "engine_load_failed") return message || code;
  const detail = message ? ` (${message})` : "";
  return `The audio engine could not load its libraries. Install the Microsoft Visual C++ x64 Redistributable and start the meeting again${detail}`;
}

export function deviceChannel(code: string, message: string): MeetingChannel | null {
  if (!code.startsWith("device_")) return null;
  if (message.startsWith("me:")) return "me";
  return message.startsWith("others:") ? "others" : null;
}

export function engineWarning(code: string, message: string, listenOthers: boolean): string {
  if (code !== "device_unavailable" || deviceChannel(code, message) !== "me") return message || code;
  return listenOthers ? "No microphone found; listening to computer audio only" : "No microphone found";
}

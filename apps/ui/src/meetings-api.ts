import { hubBase } from "./api";
import { HubRequestError, hubRequest } from "./hub-request";
import type { Meeting, MeetingCard, MeetingDetail, MeetingsStatus, StartMeetingInput } from "./meetings-types";

const ROOT = "/delegation/meetings";

const meetingPath = (id: string): string => `${ROOT}/${encodeURIComponent(id)}`;

const cardPath = (id: string, cardId: string): string => `${meetingPath(id)}/cards/${encodeURIComponent(cardId)}`;

export const fetchMeetingsStatus = (): Promise<MeetingsStatus> => hubRequest("GET", `${ROOT}/status`);

export const installMeetingAssets = (): Promise<MeetingsStatus> => hubRequest("POST", `${ROOT}/assets/install`, { confirm: true });

export const cancelMeetingAssets = (): Promise<MeetingsStatus> => hubRequest("POST", `${ROOT}/assets/cancel`);

export const fetchMeetings = async (): Promise<Meeting[]> => (await hubRequest<{ meetings: Meeting[] }>("GET", ROOT)).meetings;

export const startMeeting = (input: StartMeetingInput): Promise<MeetingDetail> => hubRequest("POST", ROOT, input);

export const fetchMeeting = (id: string): Promise<MeetingDetail> => hubRequest("GET", meetingPath(id));

export const controlMeeting = (id: string, action: "pause" | "resume" | "stop"): Promise<Meeting> =>
  hubRequest("POST", `${meetingPath(id)}/${action}`);

export const askMeeting = (id: string, question: string): Promise<MeetingCard> => hubRequest("POST", `${meetingPath(id)}/ask`, { question });

export const deepenMeetingCard = (id: string, cardId: string): Promise<MeetingCard> => hubRequest("POST", `${cardPath(id, cardId)}/deepen`);

export const patchMeetingCard = (id: string, cardId: string, patch: { pinned?: boolean; dismissed?: boolean }): Promise<MeetingCard> =>
  hubRequest("PATCH", cardPath(id, cardId), patch);

const personPath = (id: string, personId: number): string => `${meetingPath(id)}/people/${personId}`;

export const installVoiceAssets = (): Promise<MeetingsStatus> => hubRequest("POST", `${ROOT}/assets/install`, { confirm: true, voices: true });

export const renameMeetingPerson = (id: string, personId: number, name: string): Promise<void> => hubRequest("PATCH", personPath(id, personId), { name });

export const mergeMeetingPerson = (id: string, personId: number, into: number): Promise<void> => hubRequest("POST", `${personPath(id, personId)}/merge`, { into });

export const assignMeetingLine = (id: string, segmentId: number, personId: number | "new" | null): Promise<void> =>
  hubRequest("PATCH", `${meetingPath(id)}/segments/${segmentId}`, { personId });

export const deleteMeeting = (id: string): Promise<void> => hubRequest("DELETE", meetingPath(id));

export async function fetchMeetingExport(id: string): Promise<string> {
  const res = await fetch(`${hubBase}${meetingPath(id)}/export`);
  if (!res.ok) throw new HubRequestError(`export failed (${res.status})`, res.status, null);
  return res.text();
}

export function downloadMarkdown(fileName: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

import type { OpsNoteKind } from "./operations-types";

export const NOTE_KIND_LABEL: Readonly<Record<OpsNoteKind, string>> = {
  learning: "Learning",
  baseline: "Baseline",
  caveat: "Caveat",
};

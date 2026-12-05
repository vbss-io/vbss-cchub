import type { BoardCheckbox, BoardCreateInput, BoardNoteItem, BoardProject, BoardStatus, BoardTask, BoardToday } from "./delegation";

export const BOARD_STATUSES: readonly BoardStatus[] = ["blocked", "hold", "todo", "doing", "done", "archived"];

export const BOARD_STATUS_LABEL: Record<BoardStatus, string> = {
  blocked: "Blocked",
  hold: "Hold",
  todo: "To-Do",
  doing: "Doing",
  done: "Done",
  archived: "Archived",
};

export const WORKING_STATUSES: readonly BoardStatus[] = BOARD_STATUSES.filter((status) => status !== "archived");

export const REASON_STATUSES: readonly BoardStatus[] = ["blocked", "hold", "archived"];

export const DONE_SECTION_PAGE = 10;

export const DEFAULT_PRIORITY_LEVELS = 4;

const MAX_PRIORITY_DIGIT = 9;

export const supportsReason = (status: BoardStatus): boolean => REASON_STATUSES.includes(status);

export type BoardViewMode = "kanban" | "table" | "timeline";

export type TimelineZoom = "week" | "month" | "quarter";

export const TIMELINE_ZOOMS: readonly TimelineZoom[] = ["week", "month", "quarter"];

export interface BoardFilters {
  projectId: string | null;
  includeSubprojects: boolean;
  statuses: BoardStatus[];
  search: string;
  todayOnly: boolean;
  hiddenPriorities: (number | null)[];
}

export type TableSortKey = "priority" | "status" | "project" | "title" | "due";

export type TableSortDir = "asc" | "desc";

export interface TableSort {
  key: TableSortKey;
  dir: TableSortDir;
}

export const TABLE_SORT_KEYS: readonly TableSortKey[] = ["priority", "status", "project", "title", "due"];

export interface BoardPrefs {
  view: BoardViewMode;
  hideEmptyColumns: boolean;
  hideDone: boolean;
  tableSort: TableSort;
  timelineZoom: TimelineZoom;
  filters: BoardFilters;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = {
  view: "kanban",
  hideEmptyColumns: true,
  hideDone: false,
  tableSort: { key: "priority", dir: "asc" },
  timelineZoom: "month",
  filters: { projectId: null, includeSubprojects: true, statuses: [...WORKING_STATUSES], search: "", todayOnly: false, hiddenPriorities: [] },
};

export interface BoardProjectOption {
  id: string;
  label: string;
  depth: number;
}

export interface TaskPromptVars {
  project: string;
  projectPath: string;
  task: string;
  subtasks: string;
  notes: string;
  status: string;
  reason: string;
  priority: string;
}

export interface BoardFocusItem {
  project: string;
  text: string;
}

const NBSP = String.fromCharCode(160);
const INDENT_PER_DEPTH = 2;

const isStatus = (value: unknown): value is BoardStatus => typeof value === "string" && (BOARD_STATUSES as readonly string[]).includes(value);

const isPriorityDigit = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_PRIORITY_DIGIT;

function parseHiddenPriorities(value: unknown): (number | null)[] {
  if (!Array.isArray(value)) return [];
  const kept = value.filter((item): item is number | null => item === null || isPriorityDigit(item));
  return kept.filter((item, index) => kept.indexOf(item) === index);
}

function parseTableSort(value: unknown): TableSort {
  const defaults = DEFAULT_BOARD_PREFS.tableSort;
  if (typeof value !== "object" || value === null) return { ...defaults };
  const stored = value as { key?: unknown; dir?: unknown };
  const key = TABLE_SORT_KEYS.find((candidate) => candidate === stored.key);
  return { key: key ?? defaults.key, dir: stored.dir === "asc" || stored.dir === "desc" ? stored.dir : defaults.dir };
}

export function parseBoardPrefs(raw: string | null): BoardPrefs {
  if (raw === null) return DEFAULT_BOARD_PREFS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return DEFAULT_BOARD_PREFS;
  }
  if (typeof parsed !== "object" || parsed === null) return DEFAULT_BOARD_PREFS;
  const stored = parsed as { view?: unknown; hideEmptyColumns?: unknown; hideDone?: unknown; tableSort?: unknown; timelineZoom?: unknown; filters?: unknown };
  const filters = typeof stored.filters === "object" && stored.filters !== null ? (stored.filters as Record<string, unknown>) : {};
  const defaults = DEFAULT_BOARD_PREFS.filters;
  return {
    view: stored.view === "table" || stored.view === "kanban" || stored.view === "timeline" ? stored.view : DEFAULT_BOARD_PREFS.view,
    hideEmptyColumns: typeof stored.hideEmptyColumns === "boolean" ? stored.hideEmptyColumns : DEFAULT_BOARD_PREFS.hideEmptyColumns,
    hideDone: typeof stored.hideDone === "boolean" ? stored.hideDone : DEFAULT_BOARD_PREFS.hideDone,
    tableSort: parseTableSort(stored.tableSort),
    timelineZoom: TIMELINE_ZOOMS.find((zoom) => zoom === stored.timelineZoom) ?? DEFAULT_BOARD_PREFS.timelineZoom,
    filters: {
      projectId: typeof filters.projectId === "string" && filters.projectId !== "" ? filters.projectId : defaults.projectId,
      includeSubprojects: typeof filters.includeSubprojects === "boolean" ? filters.includeSubprojects : defaults.includeSubprojects,
      statuses: Array.isArray(filters.statuses) ? filters.statuses.filter(isStatus) : [...defaults.statuses],
      search: typeof filters.search === "string" ? filters.search : defaults.search,
      todayOnly: typeof filters.todayOnly === "boolean" ? filters.todayOnly : defaults.todayOnly,
      hiddenPriorities: parseHiddenPriorities(filters.hiddenPriorities),
    },
  };
}

export function activeStatuses(filters: BoardFilters): BoardStatus[] {
  const picked = BOARD_STATUSES.filter((status) => filters.statuses.includes(status));
  return picked.length > 0 ? picked : [...WORKING_STATUSES];
}

export function kanbanColumns(filters: BoardFilters): BoardStatus[] {
  return activeStatuses(filters).includes("archived") ? [...BOARD_STATUSES] : [...WORKING_STATUSES];
}

export function visibleKanbanColumns(columns: BoardStatus[], counts: Record<BoardStatus, number>, hideEmpty: boolean, dragging: boolean): BoardStatus[] {
  if (!hideEmpty || dragging) return columns;
  return columns.filter((status) => counts[status] > 0);
}

export function expandableIds(tasks: BoardTask[]): string[] {
  return tasks.flatMap((task) => [task.id, ...expandableIds(task.subtasks)]);
}

export function priorityLevelList(levels: number | null | undefined, current: number | null = null): number[] {
  const count = typeof levels === "number" && Number.isInteger(levels) && levels >= 1 && levels <= MAX_PRIORITY_DIGIT + 1 ? levels : DEFAULT_PRIORITY_LEVELS;
  const list = Array.from({ length: count }, (_, level) => level);
  return current !== null && !list.includes(current) ? [...list, current] : list;
}

export function priorityFilterLevels(levels: number | null | undefined, tasks: BoardTask[]): number[] {
  const base = priorityLevelList(levels);
  const extra = tasks.flatMap((task) => (task.priority !== null && !base.includes(task.priority) ? [task.priority] : []));
  return [...base, ...extra.filter((level, index) => extra.indexOf(level) === index).sort((a, b) => a - b)];
}

export function priorityLabel(priority: number): string {
  return `P${priority}`;
}

export function priorityTone(priority: number, levels: number | null | undefined): 0 | 1 | 2 | 3 {
  const last = priorityLevelList(levels).length - 1;
  if (priority > 0 && priority >= last) return 3;
  return Math.min(priority, 2) as 0 | 1 | 2;
}

export function comparePriority(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
}

export function sortByPriority(tasks: BoardTask[]): BoardTask[] {
  return [...tasks].sort((a, b) => comparePriority(a.priority, b.priority));
}

export function toggleHiddenPriority(hidden: (number | null)[], priority: number | null): (number | null)[] {
  return hidden.includes(priority) ? hidden.filter((item) => item !== priority) : [...hidden, priority];
}

export type TodayAvailability = "off" | "missing" | "ready";

export function todayAvailability(today: BoardToday | null): TodayAvailability {
  if (today === null) return "off";
  return today.exists ? "ready" : "missing";
}

export function multiSelectSummary(label: string, selected: string[], total: number): string {
  if (selected.length >= total) return `${label}: All`;
  if (selected.length === 0) return `${label}: None`;
  if (selected.length <= 2) return `${label}: ${selected.join(", ")}`;
  return `${label}: ${selected.length} of ${total}`;
}

const sameStatusSet = (a: readonly BoardStatus[], b: readonly BoardStatus[]): boolean => a.length === b.length && a.every((status) => b.includes(status));

export const hasDefaultStatuses = (filters: BoardFilters): boolean => sameStatusSet(activeStatuses(filters), WORKING_STATUSES);

export function statusFilterSummary(filters: BoardFilters): string {
  const active = activeStatuses(filters);
  if (hasDefaultStatuses(filters)) return "Status: All but Archived";
  return multiSelectSummary("Status", active.map((status) => BOARD_STATUS_LABEL[status]), BOARD_STATUSES.length);
}

const priorityName = (level: number | null): string => (level === null ? "No priority" : priorityLabel(level));

export function priorityFilterSummary(filters: BoardFilters, levels: (number | null)[]): string {
  const shown = levels.filter((level) => !filters.hiddenPriorities.includes(level));
  return multiSelectSummary("Priority", shown.map(priorityName), levels.length);
}

export function viewSummary(prefs: BoardPrefs, availability: TodayAvailability): string {
  const on = Number(prefs.hideEmptyColumns) + Number(prefs.filters.todayOnly && availability !== "off");
  return on === 0 ? "View" : `View: ${on} on`;
}

export function hasCustomFilters(prefs: BoardPrefs, availability: TodayAvailability): boolean {
  const { filters } = prefs;
  const defaults = DEFAULT_BOARD_PREFS;
  if (filters.projectId !== null) return true;
  if (!hasDefaultStatuses(filters)) return true;
  if (filters.hiddenPriorities.length > 0) return true;
  if (filters.todayOnly && availability !== "off") return true;
  if (filters.search.trim() !== "") return true;
  if (prefs.hideDone !== defaults.hideDone) return true;
  return prefs.hideEmptyColumns !== defaults.hideEmptyColumns;
}

export function resetFilterPrefs(prefs: BoardPrefs): BoardPrefs {
  const defaults = DEFAULT_BOARD_PREFS;
  return {
    ...prefs,
    hideEmptyColumns: defaults.hideEmptyColumns,
    hideDone: defaults.hideDone,
    filters: { ...defaults.filters, statuses: [...defaults.filters.statuses], hiddenPriorities: [] },
  };
}

export type FilterChipId = "status" | "priority" | "today" | "hideDone" | "showEmpty" | "subprojects";

export interface FilterChip {
  id: FilterChipId;
  label: string;
}

export interface FilterChipContext {
  availability: TodayAvailability;
  levels: (number | null)[];
  projectSelected: boolean;
}

export function filterChips(prefs: BoardPrefs, context: FilterChipContext): FilterChip[] {
  const { filters } = prefs;
  const chips: FilterChip[] = [];
  if (!hasDefaultStatuses(filters)) chips.push({ id: "status", label: statusFilterSummary(filters) });
  if (filters.hiddenPriorities.length > 0) chips.push({ id: "priority", label: priorityFilterSummary(filters, context.levels) });
  if (filters.todayOnly && context.availability !== "off") chips.push({ id: "today", label: "In today's daily" });
  if (context.projectSelected && !filters.includeSubprojects) chips.push({ id: "subprojects", label: "Without subprojects" });
  if (prefs.view === "kanban" && prefs.hideDone) chips.push({ id: "hideDone", label: "Done hidden" });
  if (prefs.view === "kanban" && !prefs.hideEmptyColumns) chips.push({ id: "showEmpty", label: "Empty columns shown" });
  return chips;
}

export function removeFilterChip(prefs: BoardPrefs, id: FilterChipId): BoardPrefs {
  const defaults = DEFAULT_BOARD_PREFS;
  if (id === "hideDone") return { ...prefs, hideDone: defaults.hideDone };
  if (id === "showEmpty") return { ...prefs, hideEmptyColumns: defaults.hideEmptyColumns };
  const filters = { ...prefs.filters };
  if (id === "status") filters.statuses = [...defaults.filters.statuses];
  else if (id === "priority") filters.hiddenPriorities = [];
  else if (id === "today") filters.todayOnly = defaults.filters.todayOnly;
  else filters.includeSubprojects = defaults.filters.includeSubprojects;
  return { ...prefs, filters };
}

export type CardMetaKey = "project" | "done" | "due" | "today" | "progress" | "repeat";

export const CARD_META_LIMIT = 3;

const CARD_META_ORDER: readonly CardMetaKey[] = ["project", "done", "due", "today", "progress", "repeat"];

export function cardMeta(present: Partial<Record<CardMetaKey, boolean>>, expanded: boolean): CardMetaKey[] {
  const available = CARD_META_ORDER.filter((key) => present[key] === true);
  return expanded ? available : available.slice(0, CARD_META_LIMIT);
}

export interface FilterNoteContext {
  projectTitle: string | null;
  availability: TodayAvailability;
}

export function activeFilterNotes(filters: BoardFilters, context: FilterNoteContext): string[] {
  const notes: string[] = [];
  if (filters.projectId !== null && context.projectTitle !== null) notes.push(`project ${context.projectTitle}`);
  const statuses = activeStatuses(filters);
  if (!hasDefaultStatuses(filters)) notes.push(`status ${statuses.map((status) => BOARD_STATUS_LABEL[status]).join(", ")}`);
  if (filters.hiddenPriorities.length > 0) notes.push(`priority hidden: ${[...filters.hiddenPriorities].sort(comparePriority).map(priorityName).join(", ")}`);
  if (filters.todayOnly && context.availability !== "off") {
    notes.push(context.availability === "missing" ? "In today's daily (today's daily does not exist yet)" : "In today's daily");
  }
  const needle = filters.search.trim();
  if (needle !== "") notes.push(`search "${needle}"`);
  return notes;
}

export function emptyResultsMessage(notes: string[]): string {
  return notes.length === 0 ? "There are no tasks to show." : `No tasks match: ${notes.join(", ")}`;
}

export function todayMissingHint(filters: BoardFilters, availability: TodayAvailability): string | null {
  return filters.todayOnly && availability === "missing" ? "Today's daily does not exist yet, so nothing is linked to it" : null;
}

export function nextTableSort(current: TableSort, key: TableSortKey): TableSort {
  if (current.key === key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  return { key, dir: "asc" };
}

function compareDue(a: string | null, b: string | null, sign: number): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return sign * a.localeCompare(b);
}

export function sortTableTasks(tasks: BoardTask[], sort: TableSort, projectLabels: ReadonlyMap<string, string>): BoardTask[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  const primary = (a: BoardTask, b: BoardTask): number => {
    if (sort.key === "priority") return a.priority === null || b.priority === null ? comparePriority(a.priority, b.priority) : sign * comparePriority(a.priority, b.priority);
    if (sort.key === "status") return sign * (BOARD_STATUSES.indexOf(a.status) - BOARD_STATUSES.indexOf(b.status));
    if (sort.key === "project") return sign * (projectLabels.get(a.projectId) ?? a.projectId).localeCompare(projectLabels.get(b.projectId) ?? b.projectId);
    if (sort.key === "due") return compareDue(a.due ?? null, b.due ?? null, sign);
    return sign * a.title.localeCompare(b.title);
  };
  return [...tasks].sort((a, b) => primary(a, b) || comparePriority(a.priority, b.priority));
}

const NOTE_TASK_LIKE = /^([-*+]\s+)?\[[ xX-]\]/;
const NOTE_FENCE_LIKE = /^(`{3,}|~{3,})/;

export function validateNoteText(text: string): string | null {
  const value = text.trim();
  if (value === "") return "Write the note first";
  if (MULTILINE.test(value)) return "A note must be a single line";
  if (NOTE_TASK_LIKE.test(value) || NOTE_FENCE_LIKE.test(value)) return "A note cannot look like a task or a code fence";
  return null;
}

function flattenTasks(tasks: BoardTask[]): BoardTask[] {
  return tasks.flatMap((task) => [task, ...flattenTasks(task.subtasks)]);
}

const rawKey = (task: BoardTask): string => JSON.stringify([task.projectId, task.raw]);

export function remapExpanded(previous: BoardTask[], next: BoardTask[], expanded: ReadonlySet<string>): ReadonlySet<string> {
  if (expanded.size === 0) return expanded;
  const nextAll = flattenTasks(next);
  const nextById = new Map(nextAll.map((task) => [task.id, task]));
  const idsByRaw = new Map<string, string[]>();
  for (const task of nextAll) idsByRaw.set(rawKey(task), [...(idsByRaw.get(rawKey(task)) ?? []), task.id]);
  const previousAll = flattenTasks(previous);
  const previousIds = new Set(previousAll.map((task) => task.id));
  const seen = new Map<string, number>();
  const result = new Set<string>();
  for (const task of previousAll) {
    const key = rawKey(task);
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    if (!expanded.has(task.id)) continue;
    const sameLine = nextById.get(task.id)?.raw === task.raw ? task.id : null;
    const moved = idsByRaw.get(key)?.[occurrence] ?? null;
    const edited = nextById.has(task.id) ? task.id : null;
    const mapped = sameLine ?? moved ?? edited;
    if (mapped !== null) result.add(mapped);
  }
  for (const id of expanded) if (!previousIds.has(id) && nextById.has(id)) result.add(id);
  return result;
}

export function allExpanded(tasks: BoardTask[], expanded: ReadonlySet<string>): boolean {
  const ids = expandableIds(tasks);
  return ids.length > 0 && ids.every((id) => expanded.has(id));
}

export function projectScope(projects: BoardProject[], projectId: string | null, includeSubprojects: boolean): Set<string> | null {
  if (projectId === null || !projects.some((project) => project.id === projectId)) return null;
  const scope = new Set<string>([projectId]);
  if (!includeSubprojects) return scope;
  let grew = true;
  while (grew) {
    grew = false;
    for (const project of projects) {
      if (project.parent !== null && scope.has(project.parent) && !scope.has(project.id)) {
        scope.add(project.id);
        grew = true;
      }
    }
  }
  return scope;
}

function searchText(task: BoardTask, project: BoardProject | undefined): string {
  const own = [task.title, task.group ?? "", ...task.notes, project?.title ?? "", project?.name ?? ""];
  const nested = task.subtasks.map((subtask) => searchText(subtask, undefined));
  return [...own, ...nested].join("\n").toLowerCase();
}

function inTodaySet(task: BoardTask, ids: ReadonlySet<string>): boolean {
  return ids.has(task.id) || task.subtasks.some((subtask) => inTodaySet(subtask, ids));
}

export function filterBoardTasks(tasks: BoardTask[], projects: BoardProject[], filters: BoardFilters, todayIds: ReadonlySet<string> | null = null): BoardTask[] {
  const scope = projectScope(projects, filters.projectId, filters.includeSubprojects);
  const statuses = activeStatuses(filters);
  const needle = filters.search.trim().toLowerCase();
  const byId = new Map(projects.map((project) => [project.id, project]));
  return tasks.filter((task) => {
    if (scope && !scope.has(task.projectId)) return false;
    if (!statuses.includes(task.status)) return false;
    if (filters.hiddenPriorities.includes(task.priority)) return false;
    if (filters.todayOnly && todayIds !== null && !inTodaySet(task, todayIds)) return false;
    return needle === "" || searchText(task, byId.get(task.projectId)).includes(needle);
  });
}

export function groupByStatus(tasks: BoardTask[]): Record<BoardStatus, BoardTask[]> {
  const groups: Record<BoardStatus, BoardTask[]> = { blocked: [], hold: [], todo: [], doing: [], done: [], archived: [] };
  for (const task of tasks) groups[task.status].push(task);
  return groups;
}

function byDoneAtDesc(a: BoardTask, b: BoardTask): number {
  if (a.doneAt === b.doneAt) return 0;
  if (a.doneAt === null) return 1;
  if (b.doneAt === null) return -1;
  return a.doneAt < b.doneAt ? 1 : -1;
}

export function orderDoneColumn(tasks: BoardTask[]): BoardTask[] {
  return [...tasks].sort(byDoneAtDesc);
}

export function capDoneSection(tasks: BoardTask[], limit: number): { tasks: BoardTask[]; hidden: number } {
  const ranked = tasks.filter((task) => task.section === "done").sort(byDoneAtDesc);
  const keep = new Set(ranked.slice(0, Math.max(0, limit)).map((task) => task.id));
  return { tasks: tasks.filter((task) => task.section !== "done" || keep.has(task.id)), hidden: ranked.length - keep.size };
}

export function doneColumnView(tasks: BoardTask[], limit: number): { tasks: BoardTask[]; hidden: number } {
  const ordered = orderDoneColumn(tasks);
  const keep = Math.max(0, limit);
  return { tasks: ordered.slice(0, keep), hidden: Math.max(0, ordered.length - keep) };
}

export const canShowFewerDone = (limit: number): boolean => limit > DONE_SECTION_PAGE;

export function todayIdSet(today: BoardToday | null): ReadonlySet<string> | null {
  return today === null ? null : new Set(today.taskIds);
}

export function todayHint(today: BoardToday | null, taskId: string): BoardCheckbox | null {
  return today?.states[taskId] ?? null;
}

export function todayAddState(today: BoardToday | null): { visible: boolean; allowed: boolean; hint: string } {
  if (today === null) return { visible: false, allowed: false, hint: "Turn on the Daily feature to link tasks to your daily" };
  if (!today.exists) return { visible: true, allowed: false, hint: "Create today's daily first" };
  return { visible: true, allowed: true, hint: "Add to today's daily" };
}

export function sweepTargets(projects: BoardProject[], filters: BoardFilters): string[] | null {
  const scope = projectScope(projects, filters.projectId, filters.includeSubprojects);
  if (scope === null) return null;
  return projects.filter((project) => scope.has(project.id)).map((project) => project.id);
}

export function reasonChange(value: string, current: string | null): string | null | undefined {
  const next = value.trim();
  if (next === (current ?? "")) return undefined;
  return next === "" ? null : next;
}

export interface NewTaskDraft {
  projectId: string;
  title: string;
  status: BoardStatus;
  reason: string;
  priority: number | null;
  due?: string;
}

const MULTILINE = /[\r\n]/;

export function validateNewTask(draft: NewTaskDraft): string | null {
  if (draft.projectId === "") return "Pick a project";
  if (draft.title.trim() === "") return "Give the task a title";
  if (MULTILINE.test(draft.title.trim())) return "The title must be a single line";
  if (supportsReason(draft.status) && MULTILINE.test(draft.reason.trim())) return "The reason must be a single line";
  if ((draft.due ?? "") !== "" && !isIsoDay(draft.due ?? "")) return "The due date must be a valid date";
  if ((draft.due ?? "") !== "" && !isDayInRange(draft.due ?? "")) return DATE_RANGE_MESSAGE;
  return null;
}

export function newTaskBody(draft: NewTaskDraft, parent: BoardTask | null): BoardCreateInput {
  const reason = draft.reason.trim();
  return {
    projectId: draft.projectId,
    title: draft.title.trim(),
    status: draft.status,
    ...(supportsReason(draft.status) && reason !== "" ? { reason } : {}),
    ...(draft.priority !== null ? { priority: draft.priority } : {}),
    ...((draft.due ?? "") !== "" ? { due: draft.due } : {}),
    ...(parent ? { parentLine: parent.line, parentRaw: parent.raw } : {}),
  };
}

export interface TaskSettingsInput {
  reasonSeparator: string;
  doneSection: string;
  doneStamp: string;
  priorityTag: string;
  priorityLevels: string;
}

const PRIORITY_TAG_FORMAT = /^[A-Za-z0-9_-]+$/;

export function validateTaskSettings(values: TaskSettingsInput): Record<keyof TaskSettingsInput, string | null> {
  const levels = values.priorityLevels.trim();
  return {
    priorityTag: PRIORITY_TAG_FORMAT.test(values.priorityTag.trim()) ? null : "Use letters, digits, - or _ only",
    priorityLevels: /^\d+$/.test(levels) && Number(levels) >= 1 && Number(levels) <= 10 ? null : "Use a whole number from 1 to 10",
    reasonSeparator:
      values.reasonSeparator.trim() === ""
        ? "Use a separator with some text in it, such as \" | \""
        : MULTILINE.test(values.reasonSeparator)
          ? "The separator must be a single line"
          : null,
    doneSection: MULTILINE.test(values.doneSection) ? "The section name must be a single line" : null,
    doneStamp: MULTILINE.test(values.doneStamp)
      ? "The stamp must be a single line"
      : !values.doneStamp.includes("{{date}}")
        ? "The stamp must contain {{date}}"
        : null,
  };
}

export function candidateLabels(ids: string[], tasks: BoardTask[], projects: BoardProject[]): string[] {
  return ids.map((id) => {
    const found = findBoardTask(tasks, id);
    if (!found) return id;
    const chain = projectBreadcrumb(projects, found.projectId);
    return `${chain[chain.length - 1] ?? found.projectId}: ${found.title}`;
  });
}

export function projectBreadcrumb(projects: BoardProject[], projectId: string): string[] {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const chain: string[] = [];
  const seen = new Set<string>();
  let cursor = byId.get(projectId);
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    chain.push(cursor.title);
    cursor = cursor.parent === null ? undefined : byId.get(cursor.parent);
  }
  return chain.reverse();
}

export function projectOptions(projects: BoardProject[]): BoardProjectOption[] {
  return projects.map((project) => ({ id: project.id, depth: project.depth, label: `${NBSP.repeat(project.depth * INDENT_PER_DEPTH)}${project.title}` }));
}

export interface CountedProjectOption extends BoardProjectOption {
  count: number;
}

export interface CountedProjectOptions {
  total: number;
  options: CountedProjectOption[];
}

export function countedProjectOptions(projects: BoardProject[], tasks: readonly BoardTask[], includeSubprojects: boolean): CountedProjectOptions {
  const own = new Map<string, number>();
  for (const task of tasks) own.set(task.projectId, (own.get(task.projectId) ?? 0) + 1);
  const options = projectOptions(projects).map((option) => {
    const scope = projectScope(projects, option.id, includeSubprojects);
    let count = 0;
    for (const id of scope ?? []) count += own.get(id) ?? 0;
    return { ...option, count, label: `${option.label} (${count})` };
  });
  return { total: tasks.length, options };
}

export function withoutPickerHidden<T extends { id: string }>(options: readonly T[], projects: readonly BoardProject[], keepId: string | null): T[] {
  const hidden = new Set(projects.filter((project) => project.pickerHidden && project.id !== keepId).map((project) => project.id));
  return options.filter((option) => !hidden.has(option.id));
}

export function subtaskProgress(task: BoardTask): { done: number; total: number } {
  let done = 0;
  let total = 0;
  const visit = (items: BoardTask[]): void => {
    for (const item of items) {
      total += 1;
      if (item.status === "done") done += 1;
      visit(item.subtasks);
    }
  };
  visit(task.subtasks);
  return { done, total };
}

function subtaskLines(tasks: BoardTask[], level: number): string[] {
  return tasks.flatMap((task) => {
    const mark = task.checkbox === "done" ? "x" : task.checkbox === "doing" ? "-" : " ";
    const base = task.prefix ? `${task.prefix} - ${task.title}` : task.title;
    const label = task.reason ? `${base} - ${task.reason}` : base;
    return [`${"  ".repeat(level)}- [${mark}] ${label}`, ...subtaskLines(task.subtasks, level + 1)];
  });
}

export function taskPromptVars(project: BoardProject, task: BoardTask): TaskPromptVars {
  const subtasks = subtaskLines(task.subtasks, 0);
  return {
    project: project.title,
    projectPath: project.path,
    task: task.title,
    subtasks: subtasks.length > 0 ? subtasks.join("\n") : "none",
    notes: task.notes.length > 0 ? task.notes.map((note) => `- ${note}`).join("\n") : "none",
    status: task.status,
    reason: task.reason ?? "none",
    priority: task.priority === null ? "none" : priorityLabel(task.priority),
  };
}

export function renderTaskDelegatePrompt(template: string, vars: TaskPromptVars): string {
  return template
    .split("{{project}}")
    .join(vars.project)
    .split("{{projectPath}}")
    .join(vars.projectPath)
    .split("{{task}}")
    .join(vars.task)
    .split("{{subtasks}}")
    .join(vars.subtasks)
    .split("{{notes}}")
    .join(vars.notes)
    .split("{{status}}")
    .join(vars.status)
    .split("{{reason}}")
    .join(vars.reason)
    .split("{{priority}}")
    .join(vars.priority);
}

export function delegatePromptFor(template: string, project: BoardProject, task: BoardTask): string {
  return renderTaskDelegatePrompt(template, taskPromptVars(project, task));
}

export function findBoardTask(tasks: BoardTask[], id: string): BoardTask | null {
  for (const task of tasks) {
    if (task.id === id) return task;
    const nested = findBoardTask(task.subtasks, id);
    if (nested) return nested;
  }
  return null;
}

export function replaceBoardTask(tasks: BoardTask[], updated: BoardTask): BoardTask[] {
  return tasks.map((task) => {
    if (task.id === updated.id) return updated;
    if (task.subtasks.length === 0) return task;
    const subtasks = replaceBoardTask(task.subtasks, updated);
    return subtasks.some((subtask, index) => subtask !== task.subtasks[index]) ? { ...task, subtasks } : task;
  });
}

export function pickableTasks(tasks: BoardTask[], projects: BoardProject[], projectId: string | null): BoardTask[] {
  return filterBoardTasks(tasks, projects, { projectId, includeSubprojects: true, statuses: ["todo", "doing"], search: "", todayOnly: false, hiddenPriorities: [] });
}

export function focusItemFromTask(project: BoardProject, task: BoardTask): BoardFocusItem {
  return { project: project.name, text: task.title };
}

export function formatList(items: string[]): string {
  return items.join(", ");
}

export function parseList(text: string): string[] {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export type MoveDirection = "up" | "down";

export interface MoveAvailability {
  up: boolean;
  down: boolean;
}

export type OwnedItem = { kind: "task"; line: number; task: BoardTask } | { kind: "note"; line: number; note: BoardNoteItem };

const CLOSED_MOVE: MoveAvailability = { up: false, down: false };

export function orderedChildren(task: BoardTask): OwnedItem[] {
  const items: OwnedItem[] = [
    ...task.noteItems.map((note): OwnedItem => ({ kind: "note", line: note.line, note })),
    ...task.subtasks.map((subtask): OwnedItem => ({ kind: "task", line: subtask.line, task: subtask })),
  ];
  return items.sort((a, b) => a.line - b.line);
}

export function findParentTask(tasks: BoardTask[], id: string): BoardTask | null {
  for (const task of tasks) {
    if (task.subtasks.some((subtask) => subtask.id === id)) return task;
    const nested = findParentTask(task.subtasks, id);
    if (nested) return nested;
  }
  return null;
}

export const isSubtask = (tasks: BoardTask[], task: BoardTask): boolean => findParentTask(tasks, task.id) !== null;

function positionAvailability(positions: number[], index: number): MoveAvailability {
  if (index < 0) return CLOSED_MOVE;
  return { up: index > 0, down: index < positions.length - 1 };
}

export function taskMoveAvailability(tasks: BoardTask[], task: BoardTask): MoveAvailability {
  const parent = findParentTask(tasks, task.id);
  if (parent) {
    const siblings = orderedChildren(parent);
    return positionAvailability(
      siblings.map((item) => item.line),
      siblings.findIndex((item) => item.kind === "task" && item.line === task.line),
    );
  }
  const topLevel = tasks
    .filter((candidate) => candidate.projectId === task.projectId && candidate.section === task.section && candidate.group === task.group)
    .map((candidate) => candidate.line)
    .sort((a, b) => a - b);
  return positionAvailability(topLevel, topLevel.indexOf(task.line));
}

export function noteMoveAvailability(owner: BoardTask, note: BoardNoteItem): MoveAvailability {
  const siblings = orderedChildren(owner);
  return positionAvailability(
    siblings.map((item) => item.line),
    siblings.findIndex((item) => item.kind === "note" && item.line === note.line),
  );
}

export interface ParentCandidate {
  task: BoardTask;
  level: number;
}

export function parentCandidates(tasks: BoardTask[], projectId: string, exclude: BoardTask | null = null): ParentCandidate[] {
  const found: ParentCandidate[] = [];
  const visit = (items: BoardTask[], level: number): void => {
    for (const item of [...items].sort((a, b) => a.line - b.line)) {
      if (exclude !== null && item.id === exclude.id) continue;
      found.push({ task: item, level });
      visit(item.subtasks, level + 1);
    }
  };
  visit(
    tasks.filter((task) => task.projectId === projectId),
    0,
  );
  return found;
}

export function moveTargetProjects(projects: BoardProject[], currentProjectId: string): BoardProjectOption[] {
  return projectOptions(projects.filter((project) => project.id !== currentProjectId));
}

export type TaskAnchor = Pick<BoardTask, "id" | "projectId" | "title" | "line">;

export function findTaskAfterRefetch(tasks: BoardTask[], anchor: TaskAnchor): BoardTask | null {
  const byId = findBoardTask(tasks, anchor.id);
  if (byId && byId.projectId === anchor.projectId && byId.title === anchor.title) return byId;
  const sameTitle = flattenTasks(tasks).filter((task) => task.projectId === anchor.projectId && task.title === anchor.title);
  const nearest = [...sameTitle].sort((a, b) => Math.abs(a.line - anchor.line) - Math.abs(b.line - anchor.line))[0];
  return nearest ?? null;
}

export function remapTaskId(previous: BoardTask[], next: BoardTask[], id: string): string | null {
  const mapped = remapExpanded(previous, next, new Set([id]));
  return [...mapped][0] ?? null;
}

export const organizeFocus = (root: BoardTask, target: BoardTask, result: BoardTask): BoardTask => (target.id === root.id ? result : root);

export const obsidianUrl = (absolutePath: string): string => `obsidian://open?path=${encodeURIComponent(absolutePath)}`;

export const parentCandidateLabel = (candidate: ParentCandidate): string =>
  `${NBSP.repeat(candidate.level * INDENT_PER_DEPTH)}${candidate.task.title}${candidate.task.section === "done" ? " (done section)" : ""}`;

export function effectiveProjectOrder(projects: BoardProject[], order: readonly string[]): string[] {
  const known = new Set(projects.map((project) => project.id));
  const first = order.filter((id, index) => known.has(id) && order.indexOf(id) === index);
  const placed = new Set(first);
  return [...first, ...projects.filter((project) => !placed.has(project.id)).map((project) => project.id)];
}

export function moveInProjectOrder(order: readonly string[], id: string, direction: MoveDirection): string[] {
  const index = order.indexOf(id);
  const target = direction === "up" ? index - 1 : index + 1;
  const next = [...order];
  if (index < 0 || target < 0 || target >= next.length) return next;
  [next[index], next[target]] = [next[target] as string, next[index] as string];
  return next;
}

export interface ProjectTaskGroup {
  project: BoardProject;
  tasks: BoardTask[];
}

function unknownProject(projectId: string): BoardProject {
  return { id: projectId, name: projectId, title: projectId, parent: null, depth: 0, path: "", workspace: null, workspaceSource: null, pickerHidden: false };
}

export function groupTasksByProject(tasks: BoardTask[], projects: BoardProject[], order: readonly string[]): ProjectTaskGroup[] {
  const byProject = new Map<string, BoardTask[]>();
  for (const task of tasks) byProject.set(task.projectId, [...(byProject.get(task.projectId) ?? []), task]);
  const byId = new Map(projects.map((project) => [project.id, project]));
  const known = effectiveProjectOrder(projects, order).flatMap((id) => {
    const project = byId.get(id);
    const items = byProject.get(id);
    return project && items ? [{ project, tasks: items }] : [];
  });
  const extra = [...byProject.keys()].filter((id) => !byId.has(id)).map((id) => ({ project: unknownProject(id), tasks: byProject.get(id) ?? [] }));
  return [...known, ...extra];
}

export interface TodayStatusBadge {
  tone: "linked" | "sync";
  label: string;
  title: string;
}

export function todayStatusBadge(inToday: boolean, checkbox: BoardCheckbox | null, outOfSync: boolean, subtaskNames: readonly string[] = []): TodayStatusBadge | null {
  const subtaskNote = subtaskNames.length > 0 ? `Subtask out of sync with the daily: ${subtaskNames.join(", ")}` : null;
  if (!inToday) return subtaskNote === null ? null : { tone: "sync", label: "Subtask out of sync", title: subtaskNote };
  const linked = checkbox ? `Linked in today's daily as ${BOARD_STATUS_LABEL[checkbox]}.` : "Linked in today's daily.";
  if (!outOfSync && subtaskNote === null) {
    return { tone: "linked", label: checkbox ? `Today · ${BOARD_STATUS_LABEL[checkbox]}` : "Today", title: "Linked in today's daily" };
  }
  if (!outOfSync) return { tone: "sync", label: "Today · subtask out of sync", title: `${linked} ${subtaskNote}` };
  const own = `${linked} The daily checkbox differs from this status`;
  return { tone: "sync", label: "Today · out of sync", title: subtaskNote === null ? own : `${own}. ${subtaskNote}` };
}

export function subtaskMismatches(task: BoardTask, today: BoardToday | null): BoardTask[] {
  const ids = mismatchIdSet(today);
  if (ids.size === 0) return [];
  return flattenTasks(task.subtasks).filter((subtask) => ids.has(subtask.id));
}

export interface DailyOutOfSyncShape {
  mismatch: boolean;
  recurredToday?: boolean;
  children?: readonly { mismatch: boolean }[];
}

export const dailyItemRecurredToday = (item: DailyOutOfSyncShape): boolean => item.recurredToday === true;

export const dailyItemOutOfSync = (item: DailyOutOfSyncShape): boolean =>
  !dailyItemRecurredToday(item) && (item.mismatch || (item.children ?? []).some((child) => child.mismatch));

export const FINISHED_OCCURRENCE_HINT = "Finished occurrence - edit it in Obsidian";

export function isFinishedOccurrence(task: BoardTask, doneEnabled: boolean): boolean {
  if ((task.repeat ?? null) === null || task.doneAt === null) return false;
  return task.section === "done" || !doneEnabled;
}

export function finishedOccurrenceIds(tasks: BoardTask[], doneEnabled: boolean): ReadonlySet<string> {
  return new Set(tasks.filter((task) => isFinishedOccurrence(task, doneEnabled)).flatMap((task) => flattenTasks([task]).map((item) => item.id)));
}

export interface TaskDates {
  start: string | null;
  scheduled: string | null;
  due: string | null;
  repeat: string | null;
}

export const taskDates = (task: BoardTask): TaskDates => ({
  start: task.start ?? null,
  scheduled: task.scheduled ?? null,
  due: task.due ?? null,
  repeat: task.repeat ?? null,
});

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isIsoDay(value: string): boolean {
  const match = ISO_DAY.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export const DATE_MIN_YEAR = 2000;

export const DATE_MAX_YEAR = 2100;

export const DATE_RANGE_MESSAGE = `The year must be between ${DATE_MIN_YEAR} and ${DATE_MAX_YEAR}`;

export const isDayInRange = (value: string): boolean => {
  const year = Number(value.slice(0, 4));
  return isIsoDay(value) && year >= DATE_MIN_YEAR && year <= DATE_MAX_YEAR;
};

export type DateDraftOutcome = { kind: "none" } | { kind: "commit"; value: string | null } | { kind: "invalid"; message: string };

export function resolveDateDraft(draft: string, committed: string | null, badInput: boolean): DateDraftOutcome {
  if (draft === "") {
    if (badInput) return { kind: "invalid", message: "Enter a complete date" };
    return committed === null ? { kind: "none" } : { kind: "commit", value: null };
  }
  if (!isIsoDay(draft)) return { kind: "invalid", message: "Enter a valid date" };
  if (!isDayInRange(draft)) return { kind: "invalid", message: DATE_RANGE_MESSAGE };
  return draft === committed ? { kind: "none" } : { kind: "commit", value: draft };
}

export function formatDayMonth(value: string | null): string {
  if (value === null || !isIsoDay(value)) return "";
  return `${value.slice(8, 10)}/${value.slice(5, 7)}`;
}

export type DueTone = "overdue" | "today" | "later";

export function dueTone(due: string | null, status: BoardStatus, today: string): DueTone | null {
  if (due === null) return null;
  if (status === "done" || status === "archived") return "later";
  if (due < today) return "overdue";
  return due === today ? "today" : "later";
}

export interface DueChip {
  label: string;
  tone: DueTone;
  title: string;
}

export function dueChip(task: BoardTask, today: string): DueChip | null {
  const due = task.due ?? null;
  const tone = dueTone(due, task.status, today);
  if (due === null || tone === null || !isIsoDay(due)) return null;
  const full = `${formatDayMonth(due)}/${due.slice(0, 4)}`;
  return { label: formatDayMonth(due), tone, title: tone === "overdue" ? `Due ${full} - overdue` : tone === "today" ? `Due ${full} - today` : `Due ${full}` };
}

export const recurrenceNotice = (task: BoardTask): string => {
  const due = formatDayMonth(task.due ?? null);
  return due === "" ? "Done - reopened" : `Done - next one on ${due}`;
};

export interface RepeatPreset {
  value: string;
  label: string;
}

export const REPEAT_NONE = "";

export const REPEAT_CUSTOM = "__custom";

export const REPEAT_PRESETS: readonly RepeatPreset[] = [
  { value: "every day", label: "Every day" },
  { value: "every weekday", label: "Every weekday" },
  { value: "every week", label: "Every week" },
  { value: "every 2 weeks", label: "Every 2 weeks" },
  { value: "every month", label: "Every month" },
  { value: "every year", label: "Every year" },
];

const normalizeRule = (rule: string): string => rule.trim().replace(/\s+/g, " ").toLowerCase();

export function repeatChoice(repeat: string | null): { select: string; custom: string } {
  if (repeat === null || repeat.trim() === "") return { select: REPEAT_NONE, custom: "" };
  const preset = REPEAT_PRESETS.find((item) => item.value === normalizeRule(repeat));
  return preset ? { select: preset.value, custom: "" } : { select: REPEAT_CUSTOM, custom: repeat };
}

export function repeatFromChoice(select: string, custom: string): string | null | undefined {
  if (select === REPEAT_NONE) return null;
  if (select !== REPEAT_CUSTOM) return select;
  const rule = custom.trim();
  return rule === "" || MULTILINE.test(rule) ? undefined : rule;
}

export function syncFailureNotice(failed: readonly { taskId: string; error: string }[], updated: number): string {
  const lines = failed.map((entry) => `${entry.taskId}: ${entry.error}`).join("; ");
  const done = updated > 0 ? `${updated} updated, ` : "";
  return `${done}${failed.length} could not be synced - ${lines}`;
}

export const mismatchIdSet = (today: BoardToday | null): ReadonlySet<string> => new Set(today?.mismatch ?? []);

export const isOutOfSync = (today: BoardToday | null, id: string): boolean => (today?.mismatch ?? []).includes(id);

export const isLinkedToday = (today: BoardToday | null, id: string): boolean => today !== null && (today.taskIds.includes(id) || id in today.states);

export function countSubtasks(task: BoardTask): number {
  return task.subtasks.reduce((total, subtask) => total + 1 + countSubtasks(subtask), 0);
}

export function addToTodayNotice(task: BoardTask, projectTitle: string, subtask: boolean): string {
  if (subtask) return `Added subtask "${task.title}" to today under ${projectTitle}`;
  const count = countSubtasks(task);
  const suffix = count === 0 ? "" : ` with ${count} subtask${count === 1 ? "" : "s"}`;
  return `Added "${task.title}" to today under ${projectTitle}${suffix}`;
}

export type TaskMenuAction =
  | { type: "status"; status: BoardStatus }
  | { type: "priority"; priority: number | null }
  | { type: "today" }
  | { type: "sync-daily" }
  | { type: "use-daily" }
  | { type: "delegate" }
  | { type: "details" };

export interface TaskMenuEntry {
  id: string;
  label: string;
  title?: string;
  disabled: boolean;
  separator: boolean;
  action: TaskMenuAction;
}

export interface TaskMenuContext {
  levels?: number | null;
  addState: { visible: boolean; allowed: boolean; hint: string };
  inToday: boolean;
  outOfSync: boolean;
  dailyState: BoardCheckbox | null;
  subtask: boolean;
  finished?: boolean;
}

export function taskMenuEntries(task: BoardTask, context: TaskMenuContext): TaskMenuEntry[] {
  const entry = (id: string, label: string, action: TaskMenuAction, extra: Partial<Pick<TaskMenuEntry, "title" | "disabled" | "separator">> = {}): TaskMenuEntry => ({
    id,
    label,
    disabled: false,
    separator: false,
    action,
    ...extra,
  });
  if (context.finished) return [entry("details", "Open details", { type: "details" })];
  const entries: TaskMenuEntry[] = BOARD_STATUSES.filter((status) => status !== task.status).map((status) =>
    entry(`status:${status}`, `Move to ${BOARD_STATUS_LABEL[status]}`, { type: "status", status }),
  );
  const levels = priorityLevelList(context.levels).filter((level) => level !== task.priority);
  const priorities = levels.map((level) => entry(`priority:${level}`, `Priority ${priorityLabel(level)}`, { type: "priority", priority: level }));
  if (task.priority !== null) priorities.push(entry("priority:none", "No priority", { type: "priority", priority: null }));
  entries.push(...priorities.map((item, index) => (index === 0 ? { ...item, separator: true } : item)));
  const today: TaskMenuEntry[] = [];
  if (context.inToday && context.outOfSync) {
    today.push(entry("sync-daily", "Sync to daily", { type: "sync-daily" }, { title: "Write this status into today's daily" }));
    if (context.dailyState !== null) {
      today.push(entry("use-daily", `Use daily (${BOARD_STATUS_LABEL[context.dailyState]})`, { type: "use-daily" }, { title: "Set this task from today's daily checkbox" }));
    }
  }
  if (!context.inToday && context.addState.visible) {
    today.push(
      entry("today", context.subtask ? "Add this subtask to today" : "Add to today", { type: "today" }, { disabled: !context.addState.allowed, title: context.addState.hint }),
    );
  }
  entries.push(...today.map((item, index) => (index === 0 ? { ...item, separator: true } : item)));
  entries.push(entry("delegate", "Delegate...", { type: "delegate" }, { separator: true }), entry("details", "Open details", { type: "details" }));
  return entries;
}

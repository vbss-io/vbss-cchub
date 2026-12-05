import { HubRequestError, hubRequest } from "./hub-request";
import { isMissingRoute, MERGE_UNSUPPORTED } from "./operations-decisions";
import type { DashRender, DashView, DashWarning } from "./operations-dashboard";
import { OPS_ALERTS_EVENT } from "./operations-nav";
import type {
  OpsActivityFilter,
  OpsActivityItem,
  OpsAgent,
  OpsAgentConfig,
  OpsAgentDetail,
  OpsAgentNote,
  OpsAgentState,
  OpsAlerts,
  OpsAskResult,
  OpsChain,
  OpsChainInput,
  OpsChainRun,
  OpsChainState,
  OpsCollectionRun,
  OpsCollectStarted,
  OpsActBody,
  OpsActOptions,
  OpsDecision,
  OpsDeferredQuestion,
  OpsDecisionPatch,
  OpsDecisionStatus,
  OpsExportResult,
  OpsFlow,
  OpsFlowSummary,
  OpsGlobalLimits,
  OpsImportResult,
  OpsInvestigation,
  OpsInvestigationDetail,
  OpsInvestigationStatus,
  OpsNotification,
  OpsOverview,
  OpsPauseResult,
  OpsPresets,
  OpsBriefing,
  OpsKeyMetricRef,
  OpsProject,
  OpsProjectDetail,
  OpsProjectGaps,
  OpsProjectOverview,
  OpsProposal,
  OpsProposalStatus,
  OpsReport,
  OpsRun,
  OpsReportExportSummary,
  OpsReportGit,
  OpsSettings,
  OpsSnapshotRecord,
  OpsSource,
  OpsSourceInput,
  OpsSourceTestResult,
  OpsStats,
  OpsTableFiles,
  OpsTableTemplate,
  OpsUploadInput,
  OpsUploadResult,
} from "./operations-types";

const root = "/delegation/operations";

const enc = encodeURIComponent;

export const fetchOpsOverview = (): Promise<OpsOverview> => hubRequest("GET", `${root}/overview`);

export const fetchOpsSettings = (): Promise<OpsSettings> => hubRequest("GET", `${root}/settings`);

export const saveOpsLimits = (limits: OpsGlobalLimits): Promise<OpsSettings> => hubRequest("PUT", `${root}/settings`, { limits });

export const saveOpsPresetDirs = (limits: OpsGlobalLimits, presetDirs: string[]): Promise<OpsSettings> => hubRequest("PUT", `${root}/settings`, { limits, presetDirs });

export const saveOpsReportDir = (reportDir: string | null): Promise<OpsSettings> => hubRequest("PUT", `${root}/settings`, { reportDir });

export const saveOpsReportGit = (reportGit: Partial<OpsReportGit>): Promise<OpsSettings> => hubRequest("PUT", `${root}/settings`, { reportGit });

export const exportOpsReports = (): Promise<OpsReportExportSummary> => hubRequest("POST", `${root}/reports/export`, {});

async function orMissing<T>(load: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (err instanceof HubRequestError && err.status === 404) return fallback;
    throw err;
  }
}

export const pauseOperations = (cancelActive: boolean): Promise<OpsPauseResult> => hubRequest("POST", `${root}/pause-all`, { cancelActive });

export const resumeOperations = (): Promise<OpsPauseResult> => hubRequest("POST", `${root}/resume`);

export const fetchOpsProjects = (): Promise<OpsProject[]> => hubRequest("GET", `${root}/projects`);

export const createOpsProject = (name: string): Promise<OpsProject> => hubRequest("POST", `${root}/projects`, { name });

export const updateOpsProject = (id: string, patch: { name?: string; slug?: string; keyMetrics?: OpsKeyMetricRef[] }): Promise<OpsProject> => hubRequest("PUT", `${root}/projects/${enc(id)}`, patch);

export const deleteOpsProject = (id: string): Promise<{ ok: boolean }> => hubRequest("DELETE", `${root}/projects/${enc(id)}`);

export const fetchOpsSources = (): Promise<OpsSource[]> => hubRequest("GET", `${root}/sources`);

export const createOpsSource = (input: OpsSourceInput): Promise<OpsSource> => hubRequest("POST", `${root}/sources`, input);

export const updateOpsSource = (id: string, input: OpsSourceInput): Promise<OpsSource> => hubRequest("PUT", `${root}/sources/${enc(id)}`, input);

export const archiveOpsSource = (id: string): Promise<OpsSource> => hubRequest("DELETE", `${root}/sources/${enc(id)}`);

export const testOpsSource = (id: string): Promise<OpsSourceTestResult> => hubRequest("POST", `${root}/sources/${enc(id)}/test`);

export const fetchOpsAgents = (includeArchived = false): Promise<OpsAgent[]> => hubRequest("GET", `${root}/agents${includeArchived ? "?archived=1" : ""}`);

export const fetchOpsAgent = (id: string): Promise<OpsAgentDetail> => hubRequest("GET", `${root}/agents/${enc(id)}`);

export const createOpsAgent = (name: string, config: OpsAgentConfig): Promise<OpsAgentDetail> => hubRequest("POST", `${root}/agents`, { name, config });

export const updateOpsAgent = (id: string, name: string, config: OpsAgentConfig): Promise<OpsAgentDetail> => hubRequest("PUT", `${root}/agents/${enc(id)}`, { name, config });

export const setOpsAgentState = (id: string, state: OpsAgentState): Promise<OpsAgentDetail> => hubRequest("POST", `${root}/agents/${enc(id)}/state`, { state });

export const runOpsAgent = (id: string): Promise<OpsAskResult> => hubRequest("POST", `${root}/agents/${enc(id)}/run`);

export const fetchOpsRuns = (id: string, limit = 50): Promise<OpsRun[]> => hubRequest("GET", `${root}/agents/${enc(id)}/runs?limit=${limit}`);

export const fetchOpsStats = (id: string, days: number): Promise<OpsStats> => hubRequest("GET", `${root}/agents/${enc(id)}/stats?days=${days}`);

export const fetchOpsReports = (limit = 100): Promise<OpsReport[]> => hubRequest("GET", `${root}/reports?limit=${limit}`);

export const markOpsReportRead = (id: string): Promise<OpsReport> => hubRequest("POST", `${root}/reports/${enc(id)}/read`);

export const exportOpsPack = (): Promise<OpsExportResult> => hubRequest("GET", `${root}/pack/export`);

export const importOpsPack = (pack: unknown, dryRun: boolean): Promise<OpsImportResult> => hubRequest("POST", `${root}/pack/import`, { pack, dryRun });

export const fetchOpsProjectsOverview = (): Promise<OpsProjectOverview[]> => hubRequest("GET", `${root}/projects/overview`);

export const fetchOpsBriefing = (): Promise<OpsBriefing> => hubRequest("GET", `${root}/briefing`);

export const fetchOpsProjectGaps = (): Promise<OpsProjectGaps> => hubRequest("GET", `${root}/projects/gaps`);

export const fetchOpsProjectDetail = (id: string): Promise<OpsProjectDetail> => hubRequest("GET", `${root}/projects/${enc(id)}/overview`);

export const collectOpsSource = (id: string): Promise<OpsCollectStarted> => hubRequest("POST", `${root}/sources/${enc(id)}/collect`);

export const fetchOpsCollections = (id: string, limit = 20): Promise<OpsCollectionRun[]> => hubRequest("GET", `${root}/sources/${enc(id)}/collections?limit=${limit}`);

export const fetchOpsSnapshot = (id: string): Promise<OpsSnapshotRecord> => hubRequest("GET", `${root}/snapshots/${enc(id)}`);

export const uploadOpsSourceFile = (id: string, input: OpsUploadInput): Promise<OpsUploadResult> => hubRequest("POST", `${root}/sources/${enc(id)}/upload`, input);

export function fetchOpsDecisions(filter: { status?: OpsDecisionStatus; projectId?: string; followUp?: "due" } = {}): Promise<OpsDecision[]> {
  const query = new URLSearchParams();
  if (filter.followUp !== undefined) query.set("followUp", filter.followUp);
  if (filter.status !== undefined) query.set("status", filter.status);
  if (filter.projectId !== undefined) query.set("projectId", filter.projectId);
  const text = query.toString();
  return hubRequest("GET", `${root}/decisions${text.length > 0 ? `?${text}` : ""}`);
}

async function alertsMayHaveChanged<T>(change: Promise<T>): Promise<T> {
  const done = await change;
  window.dispatchEvent(new Event(OPS_ALERTS_EVENT));
  return done;
}

export const updateOpsDecision = (id: string, patch: OpsDecisionPatch): Promise<OpsDecision> => alertsMayHaveChanged(hubRequest<OpsDecision>("PATCH", `${root}/decisions/${enc(id)}`, patch));

export const fetchOpsDecision = (id: string): Promise<OpsDecision> => hubRequest("GET", `${root}/decisions/${enc(id)}`);

export const fetchOpsActOptions = (id: string): Promise<OpsActOptions | null> =>
  hubRequest<OpsActOptions>("GET", `${root}/decisions/${enc(id)}/act-options`).catch((err: unknown) => {
    if (err instanceof HubRequestError && err.status === 404 && isMissingRoute(err.message)) return null;
    throw err;
  });

export const actOnOpsDecision = (id: string, body: OpsActBody): Promise<OpsDecision> => alertsMayHaveChanged(hubRequest<OpsDecision>("POST", `${root}/decisions/${enc(id)}/act`, body));

export const mergeOpsDecision = (id: string, into: string): Promise<OpsDecision> =>
  alertsMayHaveChanged(hubRequest<OpsDecision>("POST", `${root}/decisions/${enc(id)}/merge`, { into })).catch((err: unknown) => {
    if (err instanceof HubRequestError && err.status === 404 && isMissingRoute(err.message)) throw new HubRequestError(MERGE_UNSUPPORTED, 404, err.body);
    throw err;
  });

export const fetchOpsAlerts = (): Promise<OpsAlerts> => orMissing(() => hubRequest<OpsAlerts>("GET", `${root}/alerts`), { critical: [] });

export const fetchOpsPresets = (): Promise<OpsPresets> => orMissing(() => hubRequest<OpsPresets>("GET", `${root}/presets`), { presets: [], problems: [] });

export const createOpsEnvTemplate = (presetId: string, path: string): Promise<{ path: string }> => hubRequest("POST", `${root}/presets/${enc(presetId)}/env-template`, { path });

export const fetchOpsAgentMemory = (id: string): Promise<{ notes: OpsAgentNote[] } | null> => orMissing(() => hubRequest<{ notes: OpsAgentNote[] } | null>("GET", `${root}/agents/${enc(id)}/memory`), null);

export const deleteOpsAgentNote = (id: string, noteId: string): Promise<unknown> => hubRequest("DELETE", `${root}/agents/${enc(id)}/memory/${enc(noteId)}`);

export const clearOpsAgentMemory = (id: string): Promise<unknown> => hubRequest("DELETE", `${root}/agents/${enc(id)}/memory`);

export function fetchOpsDeferredQuestions(filter: { from?: string; to?: string }): Promise<OpsDeferredQuestion[] | null> {
  const query = new URLSearchParams();
  if (filter.from !== undefined) query.set("from", filter.from);
  if (filter.to !== undefined) query.set("to", filter.to);
  return orMissing(() => hubRequest<OpsDeferredQuestion[] | null>("GET", `${root}/deferred-questions?${query.toString()}`), null);
}

export const dismissOpsDeferredQuestion = (id: string): Promise<unknown> => hubRequest("DELETE", `${root}/deferred-questions/${enc(id)}`);

export const fetchOpsFlowSummary = (): Promise<OpsFlowSummary | null> => orMissing(() => hubRequest<OpsFlowSummary | null>("GET", `${root}/flow`), null);

const listOf = <T>(value: T[] | Record<string, T[] | undefined> | null, key: string): T[] => (Array.isArray(value) ? value : (value?.[key] ?? []));

export const fetchOpsFlow = (): Promise<OpsFlow | null> => orMissing(() => hubRequest<OpsFlow | null>("GET", `${root}/flow`), null);

export const fetchOpsChainsIfAvailable = async (): Promise<OpsChain[] | null> => {
  const found = await orMissing(() => hubRequest<OpsChain[] | { chains: OpsChain[] } | null>("GET", `${root}/chains?archived=1`), null);
  return found === null ? null : listOf(found, "chains");
};

export const fetchOpsChains = async (): Promise<OpsChain[]> => (await fetchOpsChainsIfAvailable()) ?? [];

export const createOpsChain = (input: OpsChainInput): Promise<OpsChain> => hubRequest("POST", `${root}/chains`, input);

export const updateOpsChain = (id: string, input: OpsChainInput): Promise<OpsChain> => hubRequest("PUT", `${root}/chains/${enc(id)}`, input);

export const setOpsChainState = (id: string, state: OpsChainState): Promise<OpsChain> => hubRequest("POST", `${root}/chains/${enc(id)}/state`, { state });

export const runOpsChain = (id: string): Promise<unknown> => hubRequest("POST", `${root}/chains/${enc(id)}/run`);

export const cancelOpsChainRun = (id: string): Promise<unknown> => hubRequest("POST", `${root}/chain-runs/${enc(id)}/cancel`);

export const fetchOpsChainRuns = async (id: string, limit = 20): Promise<OpsChainRun[]> =>
  listOf(await orMissing(() => hubRequest<OpsChainRun[] | { runs: OpsChainRun[] }>("GET", `${root}/chains/${enc(id)}/runs?limit=${limit}`), []), "runs");

export const followUpOpsReport = (id: string, question: string): Promise<OpsAskResult> => hubRequest("POST", `${root}/reports/${enc(id)}/follow-up`, { question });

export const fetchOpsTableFiles = (sourceId: string): Promise<OpsTableFiles> => hubRequest("GET", `${root}/sources/${enc(sourceId)}/table-files`);

export const fetchOpsTableTemplate = (): Promise<OpsTableTemplate> => hubRequest("GET", `${root}/table-template`);

export const fetchOpsDashboard = (): Promise<DashView | null> => orMissing(() => hubRequest<DashView | null>("GET", `${root}/dashboard`), null);

export const fetchOpsDashboardRender = (page: string | null, proposal: string | null = null): Promise<DashRender> =>
  hubRequest("GET", `${root}/dashboard/render${queryOf({ page: page ?? undefined, proposal: proposal ?? undefined })}`);

export const saveOpsDashboard = (layout: unknown): Promise<DashView & { warnings: DashWarning[] }> => hubRequest("PUT", `${root}/dashboard`, { layout });

export const revertOpsDashboard = (versionId: string): Promise<DashView> => hubRequest("POST", `${root}/dashboard/revert`, { versionId });

export const resetOpsDashboard = (): Promise<DashView> => hubRequest("DELETE", `${root}/dashboard`);

export const customizeOpsDashboard = (prompt: string, agentId: string): Promise<OpsAskResult> => hubRequest("POST", `${root}/dashboard/customize`, { prompt, agentId });

export const applyOpsDashboardProposal = (id: string): Promise<DashView> => hubRequest("POST", `${root}/dashboard/proposals/${enc(id)}/apply`);

export const discardOpsDashboardProposal = (id: string): Promise<DashView> => hubRequest("POST", `${root}/dashboard/proposals/${enc(id)}/discard`);

export const askOpsAgent = (id: string, question: string, projectId?: string): Promise<OpsAskResult> =>
  hubRequest("POST", `${root}/agents/${enc(id)}/ask`, projectId === undefined ? { question } : { question, projectId });

const queryOf = (params: Record<string, string | number | undefined>): string => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) query.set(key, String(value));
  const text = query.toString();
  return text.length > 0 ? `?${text}` : "";
};

export const fetchOpsActivity = (filter: OpsActivityFilter = {}): Promise<OpsActivityItem[]> =>
  hubRequest("GET", `${root}/activity${queryOf({ agentId: filter.agentId, projectId: filter.projectId, limit: filter.limit })}`);

export const fetchOpsInvestigations = (filter: { status?: OpsInvestigationStatus; agentId?: string; limit?: number } = {}): Promise<OpsInvestigation[]> =>
  hubRequest("GET", `${root}/investigations${queryOf(filter)}`);

export const fetchOpsInvestigation = (id: string): Promise<OpsInvestigationDetail> => hubRequest("GET", `${root}/investigations/${enc(id)}`);

export const fetchOpsProposals = (filter: { status?: OpsProposalStatus; limit?: number } = {}): Promise<OpsProposal[]> => hubRequest("GET", `${root}/proposals${queryOf(filter)}`);

export const approveOpsProposal = (id: string): Promise<OpsProposal> => hubRequest("POST", `${root}/proposals/${enc(id)}/approve`);

export const rejectOpsProposal = (id: string): Promise<OpsProposal> => hubRequest("POST", `${root}/proposals/${enc(id)}/reject`);

export const fetchOpsNotifications = (filter: { unread?: boolean; limit?: number } = {}): Promise<OpsNotification[]> =>
  hubRequest("GET", `${root}/notifications${queryOf({ unread: filter.unread === true ? 1 : undefined, limit: filter.limit })}`);

export const markOpsNotificationRead = (id: string): Promise<OpsNotification> => alertsMayHaveChanged(hubRequest<OpsNotification>("POST", `${root}/notifications/${enc(id)}/read`));

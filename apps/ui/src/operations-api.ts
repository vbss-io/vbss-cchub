import { hubRequest } from "./hub-request";
import type {
  OpsAgent,
  OpsAgentConfig,
  OpsAgentDetail,
  OpsAgentState,
  OpsExportResult,
  OpsGlobalLimits,
  OpsImportResult,
  OpsOverview,
  OpsPauseResult,
  OpsProject,
  OpsReport,
  OpsRun,
  OpsSettings,
  OpsSource,
  OpsSourceInput,
  OpsSourceTestResult,
  OpsStats,
} from "./operations-types";

const root = "/delegation/operations";

const enc = encodeURIComponent;

export const fetchOpsOverview = (): Promise<OpsOverview> => hubRequest("GET", `${root}/overview`);

export const fetchOpsSettings = (): Promise<OpsSettings> => hubRequest("GET", `${root}/settings`);

export const saveOpsLimits = (limits: OpsGlobalLimits): Promise<OpsSettings> => hubRequest("PUT", `${root}/settings`, { limits });

export const pauseOperations = (cancelActive: boolean): Promise<OpsPauseResult> => hubRequest("POST", `${root}/pause-all`, { cancelActive });

export const resumeOperations = (): Promise<OpsPauseResult> => hubRequest("POST", `${root}/resume`);

export const fetchOpsProjects = (): Promise<OpsProject[]> => hubRequest("GET", `${root}/projects`);

export const createOpsProject = (name: string): Promise<OpsProject> => hubRequest("POST", `${root}/projects`, { name });

export const renameOpsProject = (id: string, name: string): Promise<OpsProject> => hubRequest("PUT", `${root}/projects/${enc(id)}`, { name });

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

export const runOpsAgent = (id: string): Promise<{ run: OpsRun }> => hubRequest("POST", `${root}/agents/${enc(id)}/run`);

export const fetchOpsRuns = (id: string, limit = 50): Promise<OpsRun[]> => hubRequest("GET", `${root}/agents/${enc(id)}/runs?limit=${limit}`);

export const fetchOpsStats = (id: string, days: number): Promise<OpsStats> => hubRequest("GET", `${root}/agents/${enc(id)}/stats?days=${days}`);

export const fetchOpsReports = (limit = 100): Promise<OpsReport[]> => hubRequest("GET", `${root}/reports?limit=${limit}`);

export const markOpsReportRead = (id: string): Promise<OpsReport> => hubRequest("POST", `${root}/reports/${enc(id)}/read`);

export const exportOpsPack = (): Promise<OpsExportResult> => hubRequest("GET", `${root}/pack/export`);

export const importOpsPack = (pack: unknown, dryRun: boolean): Promise<OpsImportResult> => hubRequest("POST", `${root}/pack/import`, { pack, dryRun });

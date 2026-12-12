// Typed fetch wrapper against the Increment-2 contract.
// TODO(later): replace with OpenAPI codegen once backend is stable.

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.DEV ? "/api" : "http://localhost:8000");

// ---------------------------------------------------------------------------
// Token store — in-memory + localStorage
// ---------------------------------------------------------------------------
let _token: string | null = localStorage.getItem("queflow_token");

export function getToken(): string | null {
  return _token;
}

export function setToken(token: string): void {
  _token = token;
  localStorage.setItem("queflow_token", token);
}

export function clearToken(): void {
  _token = null;
  localStorage.removeItem("queflow_token");
}

// ---------------------------------------------------------------------------
// Core fetch helper
// ---------------------------------------------------------------------------
type RequestOptions = {
  method?: string;
  body?: unknown;
  noAuth?: boolean;
};

/** Thrown for non-2xx responses; carries the parsed `detail` string. */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  const token = getToken();
  if (token && !opts.noAuth) {
    headers["X-Auth-Token"] = token;
  }

  const resp = await fetch(`${API_BASE}${path}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  if (resp.status === 401) {
    if (!opts.noAuth && token === getToken()) clearToken();
    // Signal to router — callers/React Query error handlers will redirect.
    throw new ApiError(401, "Unauthorized — session expired");
  }

  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const payload = (await resp.json()) as { detail?: string };
      if (payload.detail) detail = payload.detail;
    } catch {
      // ignore parse errors; use status text
    }
    throw new ApiError(resp.status, detail);
  }

  if (resp.status === 204) return undefined as T;
  return resp.json() as Promise<T>;
}

/** POST a single file as multipart/form-data (field name "file"). The JSON
 * `request` helper can't be used — it forces a JSON content type. */
async function uploadFile<T>(path: string, file: File): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["X-Auth-Token"] = token;
  const form = new FormData();
  form.append("file", file);

  const resp = await fetch(`${API_BASE}${path}`, { method: "POST", headers, body: form });
  if (resp.status === 401) {
    clearToken();
    throw new ApiError(401, "Unauthorized — session expired");
  }
  if (!resp.ok) {
    let detail = `HTTP ${resp.status}`;
    try {
      const payload = (await resp.json()) as { detail?: string };
      if (payload.detail) detail = payload.detail;
    } catch {
      // ignore parse errors; use status text
    }
    throw new ApiError(resp.status, detail);
  }
  return resp.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Contract types
// ---------------------------------------------------------------------------
export type TokenKind = "bearer";

export interface SignupPayload {
  workspace_name: string;
  slug: string;
  email: string;
  password: string;
  display_name: string;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: TokenKind;
  member: MemberMe;
  workspace: Workspace;
}

export interface LoginResponse {
  access_token: string;
  token_type: TokenKind;
}

export interface MemberMe {
  id: string;
  kind: "human" | "agent";
  display_name: string;
  email: string;
  workspace_id: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
}

export interface Member {
  id: string;
  kind: "human" | "agent";
  display_name: string;
  email: string;
}

export interface Product {
  id: string;
  name: string;
  area_levels: string[];
}

export interface ProductArea {
  id: string;
  name: string;
  level_name: string;
  children: ProductArea[];
}

export type FieldType =
  | "text"
  | "long_text"
  | "dropdown"
  | "checkboxes"
  | "date"
  | "file_upload"
  | "instructions"
  | "area_picker"
  | "assignee_picker";

export interface Field {
  type: FieldType;
  key?: string;
  label?: string;
  description?: string;
  required?: boolean;
  default?: unknown;
  options?: string[];
  multiple?: boolean;
  kinds?: ("human" | "agent")[];
  accept?: string;
}

export interface TaskType {
  key: string;
  name: string;
  description?: string;
  default_assignee_kind?: "human" | "agent" | "any";
  create_fields: Field[];
  detail_fields: Field[];
}

export interface Status {
  id: string;
  name: string;
  category?: string | null;
}

export type Priority = "low" | "medium" | "high";

export interface Task {
  id: string;
  workspace_id: string;
  product_id: string;
  type_key: string;
  title: string;
  description?: string;
  status: string;
  priority: Priority;
  area_id?: string;
  area_path?: string;
  assignee_id?: string;
  reporter_id?: string;
  due_date?: string;
  board_order: number;
  custom_fields: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  deal_id?: string;
  /** The process (parent task with type_key="process") this task belongs to.
   *  `null`/absent = standalone. Processes themselves have parent_id = null. */
  parent_id?: string | null;
  /** The linked CRM company / client (1 client = 1 synced RIQ DB).
   *  `null`/absent = not linked to any client. */
  company_id?: string | null;
  /** The sprint this task is planned into. `null`/absent = backlog. */
  sprint_id?: string | null;
  /** Planned start (YYYY-MM-DD). `null`/absent means nobody stated one — the
   *  roadmap marks such a bar as inferred instead of drawing it as a plan. */
  start_date?: string | null;
  /** Effort estimate in hours, as a decimal string. `null` = not estimated,
   *  which sprint capacity counts separately — never as zero. */
  estimate_hours?: string | null;
}

export interface CreateTaskPayload {
  product_id: string;
  type_key: string;
  title: string;
  description?: string;
  /** Initial workflow status id (e.g. "backlog", "review"). Omit → backlog. */
  status?: string;
  priority?: Priority;
  area_id?: string;
  assignee_id?: string;
  due_date?: string;
  custom_fields?: Record<string, unknown>;
  deal_id?: string;
  /** The process this task belongs to. Send null/omit for a standalone task. */
  parent_id?: string | null;
  /** The CRM company / client to link the task to. Send null/omit for none. */
  company_id?: string | null;
  /** Plan the task into a sprint straight away. Omit/null = backlog. */
  sprint_id?: string | null;
  start_date?: string | null;
  estimate_hours?: string | null;
}

export interface PatchTaskPayload {
  title?: string;
  description?: string;
  status?: string;
  priority?: Priority;
  // `null` explicitly clears the field per the PATCH contract; `undefined`
  // leaves it unchanged.
  area_id?: string | null;
  assignee_id?: string | null;
  due_date?: string | null;
  board_order?: number;
  custom_fields?: Record<string, unknown>;
  /** Members newly @-tagged in the description (notify-only; not persisted). */
  mentioned_member_ids?: string[];
  deal_id?: string;
  // `null` clears the process membership; `undefined` leaves it unchanged.
  parent_id?: string | null;
  // `null` clears the linked CRM company; `undefined` leaves it unchanged.
  company_id?: string | null;
  // `null` pulls the task out of its sprint (back to the backlog).
  sprint_id?: string | null;
  // Written by the Gantt when a bar is dragged or resized.
  start_date?: string | null;
  estimate_hours?: string | null;
}

export interface AttachmentMeta {
  id: string;
  task_id?: string;
  /** Present when the attachment belongs to a comment rather than a task. */
  comment_id?: string;
  filename: string;
  mime?: string;
  size_bytes?: number;
  uploaded_by?: string;
  created_at: string;
}

export interface TaskComment {
  id: string;
  task_id: string;
  author_id?: string | null;
  body: string;
  /** Files attached to this comment (empty when none). */
  attachments?: AttachmentMeta[];
  created_at: string;
  updated_at: string;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
export const auth = {
  signup: (body: SignupPayload): Promise<AuthResponse> =>
    request("/auth/signup", { method: "POST", body, noAuth: true }),

  login: (body: LoginPayload): Promise<LoginResponse> =>
    request("/auth/login", { method: "POST", body, noAuth: true }),

  me: (): Promise<MemberMe> => request("/auth/me"),
};

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------
export const members = {
  list: (): Promise<Member[]> => request("/members"),
};

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------
export const products = {
  list: (): Promise<Product[]> => request("/products"),

  areas: (productId: string): Promise<ProductArea[]> =>
    request(`/products/${productId}/areas`),

  taskTypes: (productId: string): Promise<TaskType[]> =>
    request(`/products/${productId}/task-types`),

  statuses: (productId: string): Promise<Status[]> =>
    request(`/products/${productId}/statuses`),
};

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------
export const tasks = {
  list: (params?: {
    product_id?: string;
    status?: string;
    assignee_id?: string;
    deal_id?: string;
    company_id?: string;
    /** Filter to the children of a given process (parent task). */
    parent_id?: string;
    /** Filter to one sprint. */
    sprint_id?: string;
    /** "true" lists the backlog — tasks in no sprint at all. */
    no_sprint?: string;
  }): Promise<Task[]> => {
    const qs = params
      ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]).toString()
      : "";
    return request(`/tasks${qs}`);
  },

  create: (body: CreateTaskPayload): Promise<Task> =>
    request("/tasks", { method: "POST", body }),

  get: (id: string): Promise<Task> => request(`/tasks/${id}`),

  patch: (id: string, body: PatchTaskPayload): Promise<Task> =>
    request(`/tasks/${id}`, { method: "PATCH", body }),

  delete: (id: string): Promise<void> =>
    request(`/tasks/${id}`, { method: "DELETE" }),

  /** Per-task audit log (newest-first). See `TaskEvent`. */
  events: (taskId: string): Promise<TaskEvent[]> =>
    request(`/tasks/${taskId}/events`),
};

export interface GitHubDevice {
  challenge: string;
  user_code: string;
  interval: number;
}

export interface GitHubSignInProof {
  proof: string;
  workspaces: { id: string; name: string }[];
  can_create: boolean;
}

export const githubSignIn = {
  status: () => request<{ enabled: boolean }>("/auth/github", { noAuth: true }),
  start: () => request<GitHubDevice>("/auth/github/device", { method: "POST", noAuth: true }),
  poll: (challenge: string) => request<GitHubSignInProof | { interval: number }>(
    "/auth/github/device/poll", { method: "POST", noAuth: true, body: { challenge } }
  ),
  complete: (body: { proof: string; workspace_id?: string; action: "sign_in" | "create" }) =>
    request<{ access_token: string }>("/auth/github/complete", { method: "POST", noAuth: true, body }),
};

export interface GitHubBranch {
  id: string;
  repository: string;
  base: string;
  branch: string;
  created_by: string;
  pull_number: number | null;
  pull_author: string | null;
  rule_review: BranchRuleReview | null;
  rule_deliveries: GitHubRuleDelivery[];
}

export interface GitHubRuleDelivery {
  id: string;
  action: "opened" | "synchronize" | "reopened";
  head: string;
  state: "queued" | "running" | "done" | "failed";
  event_at: string;
  review: BranchRuleReview | null;
}

export interface ReportRuleCheck {
  kind: "report_timezone";
  path: string;
  timezone: string;
}

export interface ReportRuleFinding {
  rule: AppliedProjectRule & { check: ReportRuleCheck };
  status: "passed" | "failed" | "unverified";
  line: number | null;
  occurred_at_utc: string | null;
  restaurant_time: string | null;
  expected_date: string | null;
  actual_date: string | null;
}

export interface BranchRuleReview {
  status: "passed" | "failed" | "not_applicable" | "unverified";
  head: string;
  author: string | null;
  checked_at: string;
  findings: ReportRuleFinding[];
}

export interface GitHubPlanStatus {
  enabled: boolean;
  login: string | null;
  licensed: boolean;
  verification_pending?: boolean;
  team_id: string;
  expires_at: string | null;
}

export const taskGitHub = {
  connection: () => request<GitHubPlanStatus>("/github/connection"),
  activate: (email: string, code: string) => request<GitHubPlanStatus>(
    "/github/license", { method: "POST", body: { email, code } },
  ),
  authorize: () => request<GitHubDevice>("/github/device", { method: "POST" }),
  poll: (challenge: string) => request<{ login: string | null; interval: number | null }>(
    "/github/device/poll", { method: "POST", body: { challenge } }
  ),
  disconnect: () => request<void>("/github/connection", { method: "DELETE" }),
  repositories: () => request<{ full_name: string; default_branch: string }[]>("/github/repositories"),
  branches: (taskId: string) => request<GitHubBranch[]>(`/tasks/${taskId}/github`),
  projectRepositories: (productId: string) =>
    request<string[]>(`/products/${productId}/github-repositories`),
  createBranch: (taskId: string, repository: string) => request<GitHubBranch>(
    `/tasks/${taskId}/github/branches`, { method: "POST", body: { repository } }
  ),
  createPull: (taskId: string, branchId: string) => request<GitHubBranch>(
    `/tasks/${taskId}/github/${branchId}/pull`, { method: "POST" }
  ),
  reviewRules: (taskId: string, branchId: string) => request<GitHubBranch>(
    `/tasks/${taskId}/github/${branchId}/rule-review`, { method: "POST" }
  ),
};

export type AiProvider = "openai" | "anthropic" | "ollama" | "codex";

export interface AiConnection {
  provider: AiProvider;
  model: string;
  available: boolean;
}

export interface AiProfile {
  id: string;
  name: string;
  instructions: string;
  model: string | null;
  provider: AiProvider;
}

export interface AiSetup {
  available: boolean;
  connected: boolean;
  provider: AiProvider;
  local_codex: boolean;
  model: string;
  providers: AiProvider[];
  connections: AiConnection[];
  profiles: AiProfile[];
}

export type AiState = "queued_work" | "running_work" | "queued_review" | "running_review"
  | "approval" | "approved" | "rework" | "failed" | "cancelled";

export interface AppliedProjectRule {
  id: string;
  text: string;
  source_task_id: string | null;
  source_url: string | null;
}

export interface ProjectRule extends AppliedProjectRule {
  source_task_title: string | null;
  source_attachment_id: string | null;
  source_document_id: string | null;
  created_by_name: string | null;
  is_archived: boolean;
  check: ReportRuleCheck | null;
}

export const projectRuleLimit = 8;

export const projectRules = {
  list: (productId: string): Promise<ProjectRule[]> => request(`/products/${productId}/rules`),
  save: (taskId: string, body: { text: string; source_url: string | null; source_attachment_id?: string; check?: ReportRuleCheck }): Promise<ProjectRule> =>
    request(`/tasks/${taskId}/project-rules`, { method: "POST", body }),
  import: (taskId: string, body: { texts: string[]; source_url: string | null; source_attachment_id?: string }): Promise<ProjectRule[]> =>
    request(`/tasks/${taskId}/project-rules/import`, { method: "POST", body }),
  archive: (productId: string, ruleId: string, is_archived: boolean): Promise<ProjectRule> =>
    request(`/products/${productId}/rules/${ruleId}`, { method: "PATCH", body: { is_archived } }),
  sources: (productId: string): Promise<ContextAttachment[]> => request(`/products/${productId}/context-attachments`),
  linked: (taskId: string): Promise<string[]> => request(`/tasks/${taskId}/linked-project-rules`),
  setLinked: (taskId: string, ruleId: string, enabled: boolean): Promise<void> =>
    request(`/tasks/${taskId}/linked-project-rules/${ruleId}`, { method: enabled ? "PUT" : "DELETE" }),
  searchTasks: (productId: string, ruleId: string, q: string): Promise<{ id: string; title: string; linked: boolean }[]> =>
    request(`/products/${productId}/rules/${ruleId}/tasks?${new URLSearchParams({ q })}`),
};

export interface ContextAttachment extends AttachmentMeta {
  task_id: string;
  task_title: string;
}

export interface ContextDocument {
  id: string;
  filename: string;
  mime: string;
  size_bytes: number;
  tags: string[];
  use_for_ai: boolean;
  created_at: string;
}

export const contextDocuments = {
  list: (id: string): Promise<ContextDocument[]> => request(`/products/${id}/context-documents`),
  upload: (id: string, file: File): Promise<ContextDocument> => uploadFile(`/products/${id}/context-documents`, file),
  update: (id: string, documentId: string, body: Partial<Pick<ContextDocument, "tags" | "use_for_ai">>): Promise<ContextDocument> =>
    request(`/products/${id}/context-documents/${documentId}`, { method: "PATCH", body }),
  blob: (id: string, documentId: string): Promise<Blob> => downloadBlob(`/products/${id}/context-documents/${documentId}/download`),
  remove: (id: string, documentId: string): Promise<void> =>
    request(`/products/${id}/context-documents/${documentId}`, { method: "DELETE" }),
  createRule: (id: string, documentId: string, text: string): Promise<ProjectRule> =>
    request(`/products/${id}/context-documents/${documentId}/rules`, { method: "POST", body: { text } }),
};

interface AttemptFile {
  id: string;
  name: string;
  state: "included" | "truncated" | "unsupported" | "limit" | "unreadable";
}

export interface AiAttempt {
  id: string;
  number: number;
  state: AiState;
  created_at: string;
  worker: string;
  reviewer: string | null;
  draft: string | null;
  review: { verdict: "ready" | "changes_needed" | "unable_to_verify"; findings: string; evidence: string[] } | null;
  feedback: string | null;
  error: string | null;
  project_rules: AppliedProjectRule[];
  attachments: AttemptFile[];
  project_documents: AttemptFile[];
  github: {
    repository: string;
    branch: string;
    files: { path: string; diff: string; new: boolean }[];
  } | null;
}

export interface AiWorkflow {
  can_decide: boolean;
  attempts: AiAttempt[];
}

export interface AiLaunchTemplateInput {
  name: string;
  worker_id: string;
  reviewer_id: string | null;
}

export interface AiLaunchTemplate extends AiLaunchTemplateInput {
  id: string;
}

export const managedAi = {
  setup: (): Promise<AiSetup> => request("/ai/setup"),
  connect: (body: { api_key?: string; model: string; provider: AiProvider }): Promise<AiSetup> =>
    request("/ai/connection", { method: "PUT", body }),
  saveProfile: (body: Omit<AiProfile, "id">, id?: string): Promise<AiProfile> =>
    request(id ? `/ai/profiles/${id}` : "/ai/profiles", { method: id ? "PUT" : "POST", body }),
  templates: (): Promise<AiLaunchTemplate[]> => request("/ai/templates"),
  saveTemplate: (body: AiLaunchTemplateInput, id?: string): Promise<AiLaunchTemplate> =>
    request(id ? `/ai/templates/${id}` : "/ai/templates", { method: id ? "PUT" : "POST", body }),
  deleteTemplate: (id: string): Promise<void> => request(`/ai/templates/${id}`, { method: "DELETE" }),
  workflow: (taskId: string): Promise<AiWorkflow> => request(`/ai/tasks/${taskId}`),
  start: (
    taskId: string, worker_id: string, reviewer_id?: string, project_rule_ids: string[] = [],
    github?: { branch_id: string; paths: string[] },
  ): Promise<AiWorkflow> =>
    request(`/ai/tasks/${taskId}/start`, { method: "POST", body: { worker_id, reviewer_id, project_rule_ids, github } }),
  decide: (taskId: string, attempt_id: string, decision: "approve" | "changes" | "retry" | "cancel", feedback = ""): Promise<AiWorkflow> =>
    request(`/ai/tasks/${taskId}/decision`, { method: "POST", body: { attempt_id, decision, feedback } }),
};

// ---------------------------------------------------------------------------
// Sprints
// ---------------------------------------------------------------------------
export type SprintState = "planned" | "active" | "closed";

/** Counts behind the sprint panel. Decimal fields arrive as strings so no
 *  precision is lost on the wire; format them at the point of display. */
export interface SprintStats {
  tasks: number;
  done: number;
  estimated_hours: string;
  done_hours: string;
  /** Tasks with no estimate — shown as their own number, never folded into the
   *  hours as zeros (that would make a half-estimated sprint look nearly done). */
  unestimated: number;
}

export interface Sprint {
  id: string;
  workspace_id: string;
  product_id: string;
  company_id?: string | null;
  name: string;
  goal?: string | null;
  starts_on: string;
  ends_on: string;
  state: SprintState;
  /** `null` = capacity not set. Not the same as 0. */
  capacity_hours?: string | null;
  closed_at?: string | null;
  created_at: string;
  updated_at: string;
  stats?: SprintStats | null;
}

export interface CreateSprintPayload {
  product_id: string;
  company_id?: string | null;
  name: string;
  goal?: string | null;
  starts_on: string;
  ends_on: string;
  capacity_hours?: string | null;
  state?: SprintState;
}

export interface PatchSprintPayload {
  name?: string;
  company_id?: string | null;
  goal?: string | null;
  starts_on?: string;
  ends_on?: string;
  capacity_hours?: string | null;
  state?: SprintState;
}

export interface BurndownPoint {
  day: string;
  remaining_hours: string;
  ideal_hours: string;
}

export interface SprintBurndown {
  sprint_id: string;
  total_hours: string;
  capacity_hours?: string | null;
  unestimated: number;
  points: BurndownPoint[];
  /** Set while the window still has days ahead: points stop here because the
   *  rest hasn't happened yet. */
  truncated_at?: string | null;
}

export interface SprintCloseResult {
  sprint: Sprint;
  moved_tasks: number;
  moved_to_sprint_id?: string | null;
}

export const sprints = {
  list: (params?: { product_id?: string; company_id?: string; state?: SprintState }): Promise<Sprint[]> => {
    const qs = params
      ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]).toString()
      : "";
    return request(`/sprints${qs}`);
  },

  create: (body: CreateSprintPayload): Promise<Sprint> =>
    request("/sprints", { method: "POST", body }),

  get: (id: string): Promise<Sprint> => request(`/sprints/${id}`),

  patch: (id: string, body: PatchSprintPayload): Promise<Sprint> =>
    request(`/sprints/${id}`, { method: "PATCH", body }),

  delete: (id: string): Promise<void> =>
    request(`/sprints/${id}`, { method: "DELETE" }),

  /** Close the sprint; unfinished tasks move to `move_to_sprint_id` (or to the
   *  backlog when it is null). */
  close: (id: string, moveToSprintId: string | null): Promise<SprintCloseResult> =>
    request(`/sprints/${id}/close`, {
      method: "POST",
      body: { move_to_sprint_id: moveToSprintId },
    }),

  burndown: (id: string): Promise<SprintBurndown> =>
    request(`/sprints/${id}/burndown`),
};

// ---------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------
export const comments = {
  list: (taskId: string): Promise<TaskComment[]> =>
    request(`/tasks/${taskId}/comments`),

  create: (
    taskId: string,
    body: string,
    mentionedMemberIds: string[] = [],
  ): Promise<TaskComment> =>
    request(`/tasks/${taskId}/comments`, {
      method: "POST",
      body: { body, mentioned_member_ids: mentionedMemberIds },
    }),

  delete: (taskId: string, commentId: string): Promise<void> =>
    request(`/tasks/${taskId}/comments/${commentId}`, { method: "DELETE" }),

  /** Upload a file attachment to a comment (multipart/form-data). */
  uploadAttachment: (taskId: string, commentId: string, file: File): Promise<AttachmentMeta> =>
    uploadFile(`/tasks/${taskId}/comments/${commentId}/attachments`, file),

  /** Fetch a comment attachment's bytes. The download route is JWT-auth'd, so a
   *  bare `<img src>` would 401 — callers fetch the blob and make an object URL. */
  attachmentBlob: async (
    taskId: string,
    commentId: string,
    attachmentId: string,
  ): Promise<Blob> => {
    const headers: Record<string, string> = {};
    const token = getToken();
    if (token) headers["X-Auth-Token"] = token;
    const resp = await fetch(
      `${API_BASE}/tasks/${taskId}/comments/${commentId}/attachments/${attachmentId}/download`,
      { headers },
    );
    if (!resp.ok) throw new ApiError(resp.status, `HTTP ${resp.status}`);
    return resp.blob();
  },
};

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------
export const attachments = {
  list: (taskId: string): Promise<AttachmentMeta[]> =>
    request(`/tasks/${taskId}/attachments`),

  upload: (taskId: string, file: File): Promise<AttachmentMeta> =>
    uploadFile(`/tasks/${taskId}/attachments`, file),

  /** Fetch the raw bytes. The download route is JWT-auth'd, so a bare
   * `<img src=…>` would 401 — callers fetch the blob and make an object URL. */
  blob: (taskId: string, attachmentId: string): Promise<Blob> =>
    downloadBlob(`/tasks/${taskId}/attachments/${attachmentId}/download`),
};

async function downloadBlob(path: string): Promise<Blob> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["X-Auth-Token"] = token;
  const response = await fetch(`${API_BASE}${path}`, { headers });
  if (!response.ok) throw new ApiError(response.status, `HTTP ${response.status}`);
  return response.blob();
}

// ---------------------------------------------------------------------------
// Agent types (Phase 2A)
// ---------------------------------------------------------------------------

/** A member with kind="agent" as returned by GET /agents */
export interface AgentMember {
  id: string;
  display_name: string;
  key_count: number;
}

export interface CreateAgentPayload {
  display_name: string;
}

/** Returned ONCE at key-issue time; raw_key is never stored after this. */
export interface IssuedKey {
  id: string;
  /** Present only at creation/rotation — never returned again. */
  raw_key: string;
  prefix: string;
}

/** Key listing row — no hash/raw ever returned */
export interface ApiKeyInfo {
  id: string;
  prefix: string;
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
}

export type ActivityType =
  | "thought"
  | "action"
  | "progress"
  | "elicitation"
  | "response"
  | "blocker"
  | "error";

export type SessionState =
  | "pending"
  | "active"
  | "awaiting_input"
  | "done"
  | "error"
  | "stale";

export interface AgentActivity {
  type: ActivityType;
  body: string | null;
  created_at: string;
}

export interface AgentSession {
  id: string;
  state: SessionState;
}

/** Shape returned by GET /tasks/{id} augmented with optional session+activities */
export interface TaskDetail {
  task: Task;
  session: AgentSession | null;
  activities: AgentActivity[];
  attachments: AttachmentMeta[];
}

// ---------------------------------------------------------------------------
// Agents admin API (human JWT)
// ---------------------------------------------------------------------------
export const agentsApi = {
  list: (): Promise<AgentMember[]> => request("/agents"),

  create: (body: CreateAgentPayload): Promise<AgentMember> =>
    request("/agents", { method: "POST", body }),

  issueKey: (agentId: string, scopes?: string[]): Promise<IssuedKey> =>
    request(`/agents/${agentId}/keys`, {
      method: "POST",
      body: scopes !== undefined ? { scopes } : {},
    }),

  listKeys: (agentId: string): Promise<ApiKeyInfo[]> =>
    request(`/agents/${agentId}/keys`),

  rotateKey: (agentId: string, keyId: string): Promise<IssuedKey> =>
    request(`/agents/${agentId}/keys/${keyId}/rotate`, { method: "POST" }),

  deactivateKey: (agentId: string, keyId: string): Promise<void> =>
    request(`/agents/${agentId}/keys/${keyId}`, { method: "DELETE" }),
};

// ---------------------------------------------------------------------------
// CRM types (Phase 4)
// ---------------------------------------------------------------------------

export interface Company {
  id: string;
  workspace_id: string;
  name: string;
  domain?: string;
  notes?: string;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateCompanyPayload {
  name: string;
  domain?: string;
  notes?: string;
}

export interface PatchCompanyPayload {
  name?: string;
  domain?: string | null;
  notes?: string | null;
}

export interface Contact {
  id: string;
  workspace_id: string;
  company_id?: string;
  display_name: string;
  email?: string;
  phone?: string;
  title?: string;
  notes?: string;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateContactPayload {
  display_name: string;
  company_id?: string;
  email?: string;
  phone?: string;
  title?: string;
  notes?: string;
}

export interface PatchContactPayload {
  display_name?: string;
  company_id?: string | null;
  email?: string | null;
  phone?: string | null;
  title?: string | null;
  notes?: string | null;
}

export type DealStage = string;

export interface DealStageOption {
  id: DealStage;
  name: string | null;
}

export type CrmImportKind = "companies" | "contacts";

export interface CrmImportReport {
  rows: {
    line: number;
    name: string;
    company: string | null;
    status: "ready" | "duplicate" | "invalid";
    reason: string | null;
  }[];
  ready: number;
  duplicates: number;
  invalid: number;
}

export const crmImport = (kind: CrmImportKind, file: File, preview: boolean) =>
  uploadFile<CrmImportReport>(`/${kind}/import?preview=${preview}`, file);

export interface Deal {
  id: string;
  workspace_id: string;
  title: string;
  company_id?: string;
  company_name?: string;
  contact_id?: string;
  stage: DealStage;
  value?: number;
  currency?: string;
  owner_id?: string;
  expected_close?: string;
  notes?: string;
  board_order: number;
  is_deleted: boolean;
  created_at: string;
  updated_at: string;
}

export interface CreateDealPayload {
  title: string;
  company_id?: string | null;
  contact_id?: string | null;
  stage?: DealStage;
  value?: number | null;
  currency?: string | null;
  owner_id?: string;
  expected_close?: string | null;
  notes?: string | null;
}

export interface PatchDealPayload {
  title?: string;
  company_id?: string | null;
  contact_id?: string | null;
  stage?: DealStage;
  value?: number | null;
  currency?: string | null;
  owner_id?: string;
  expected_close?: string | null;
  notes?: string | null;
  board_order?: number;
}

// ---------------------------------------------------------------------------
// CRM API objects
// ---------------------------------------------------------------------------

export const companies = {
  list: (): Promise<Company[]> => request("/companies"),

  get: (id: string): Promise<Company> => request(`/companies/${id}`),

  create: (body: CreateCompanyPayload): Promise<Company> =>
    request("/companies", { method: "POST", body }),

  patch: (id: string, body: PatchCompanyPayload): Promise<Company> =>
    request(`/companies/${id}`, { method: "PATCH", body }),

  delete: (id: string): Promise<void> =>
    request(`/companies/${id}`, { method: "DELETE" }),
};

export const contacts = {
  list: (params?: { company_id?: string }): Promise<Contact[]> => {
    const qs = params?.company_id ? `?company_id=${params.company_id}` : "";
    return request(`/contacts${qs}`);
  },

  get: (id: string): Promise<Contact> => request(`/contacts/${id}`),

  create: (body: CreateContactPayload): Promise<Contact> =>
    request("/contacts", { method: "POST", body }),

  patch: (id: string, body: PatchContactPayload): Promise<Contact> =>
    request(`/contacts/${id}`, { method: "PATCH", body }),

  delete: (id: string): Promise<void> =>
    request(`/contacts/${id}`, { method: "DELETE" }),
};

export const deals = {
  stages: (): Promise<DealStageOption[]> => request("/deals/stages"),

  addStage: (name: string, after_stage: string | null): Promise<DealStageOption[]> =>
    request("/deals/stages", { method: "POST", body: { name, after_stage } }),

  renameStage: (id: string, name: string): Promise<DealStageOption[]> =>
    request(`/deals/stages/${id}`, { method: "PATCH", body: { name } }),

  removeStage: (id: string, target: string): Promise<DealStageOption[]> =>
    request(`/deals/stages/${id}${target ? `?move_to=${encodeURIComponent(target)}` : ""}`, { method: "DELETE" }),

  list: (params?: { stage?: DealStage; company_id?: string }): Promise<Deal[]> => {
    const qs = params
      ? "?" + new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined) as [string, string][]).toString()
      : "";
    return request(`/deals${qs}`);
  },

  get: (id: string): Promise<Deal> => request(`/deals/${id}`),

  create: (body: CreateDealPayload): Promise<Deal> =>
    request("/deals", { method: "POST", body }),

  patch: (id: string, body: PatchDealPayload): Promise<Deal> =>
    request(`/deals/${id}`, { method: "PATCH", body }),

  delete: (id: string): Promise<void> =>
    request(`/deals/${id}`, { method: "DELETE" }),
};

/** Response shape of GET /tasks/{id}/activity (human JWT, workspace-scoped). */
export interface TaskActivityResponse {
  session: AgentSession | null;
  activities: AgentActivity[];
}

// ---------------------------------------------------------------------------
// Activity Journal (audit log) — humans AND agents
// ---------------------------------------------------------------------------

/** A single audit-log entry: one thing that happened to one task. */
export type TaskEventKind =
  | "created"
  | "project_rule_created"
  | "status_changed"
  | "completed"
  | "reopened"
  | "field_changed"
  | "assigned"
  | "unassigned"
  | "deleted";

export interface TaskEvent {
  id: string;
  task_id: string;
  task_title: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_kind: "human" | "agent" | null;
  kind: TaskEventKind;
  field: string | null;
  old_value: string | null;
  new_value: string | null;
  /** ISO timestamp. */
  created_at: string;
}

export const events = {
  /** Workspace-scoped activity feed, newest-first. */
  list: (params?: { limit?: number; offset?: number }): Promise<TaskEvent[]> => {
    const qs = params
      ? "?" +
        new URLSearchParams(
          Object.entries(params)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, String(v)]) as [string, string][],
        ).toString()
      : "";
    return request(`/events${qs}`);
  },
};

// ---------------------------------------------------------------------------
// Task detail (human UI)
// ---------------------------------------------------------------------------
export const taskDetail = {
  /**
   * Fetches the task via GET /tasks/{id}, then fetches session + activities
   * via GET /tasks/{id}/activity (human JWT, workspace-scoped per contract).
   * The activity fetch degrades gracefully — if the endpoint is not yet
   * deployed (404) or returns an error, session and activities are left empty.
   */
  get: async (id: string): Promise<TaskDetail> => {
    const task = await request<Task>(`/tasks/${id}`);

    let session: AgentSession | null = null;
    let activities: AgentActivity[] = [];
    try {
      const activity = await request<TaskActivityResponse>(
        `/tasks/${id}/activity`,
      );
      session = activity.session;
      activities = activity.activities;
    } catch {
      // Endpoint not yet deployed or task has no agent session — degrade to
      // empty timeline rather than failing the whole drawer.
    }

    let attachmentList: AttachmentMeta[] = [];
    try {
      attachmentList = await attachments.list(id);
    } catch {
      // Degrade to no attachments rather than failing the whole drawer.
    }

    return { task, session, activities, attachments: attachmentList };
  },
};

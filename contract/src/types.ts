/**
 * Wire types for the `crush server` HTTP API. Field-for-field mirror of
 * internal/proto + internal/pubsub — snake_case throughout.
 */

// ---------- Workspaces & sessions ----------

export interface Workspace {
	id: string;
	path: string;
	permission_mode?: WorkspacePermissionMode;
	debug?: boolean;
	data_dir?: string;
	version?: string;
	client_id?: string;
	config?: unknown;
	/** True when the client should show first-run onboarding (v0.104+). */
	should_onboard?: boolean;
	/** Creation-request only — server responses omit it so secrets do not leak (v0.104+). */
	env?: string[];
	channels?: string[];
	/** Prompt path overrides keyed by prompt name (creation/response metadata, v0.104+). */
	prompts?: Record<string, string>;
	skills?: SkillState[];
}

/** Wire mirror of `skills.SkillState` (state: 0 = normal, 1 = error). */
export interface SkillState {
	name: string;
	path: string;
	state: 0 | 1;
	error?: string;
}

/**
 * Body for `POST /v1/workspaces`. Note: crush takes `client_id` in the
 * JSON body here (not a query param) — it registers the creating client.
 */
export interface CreateWorkspaceRequest {
	path: string;
	client_id: string;
	permission_mode?: WorkspacePermissionMode;
	debug?: boolean;
	data_dir?: string;
	env?: string[];
	channels?: string[];
	prompts?: Record<string, string>;
}

/** Error envelope returned by the API and crush on non-2xx responses. */
export interface ErrorBody {
	message?: string;
	/** Machine-readable code, e.g. "forbidden" or "invalid_code". */
	code?: string;
}

// ---------- Server ----------

/** `GET /version` response — crush server build info (proto.VersionInfo). */
export interface VersionInfo {
	version: string;
	commit: string;
	build_id: string;
	go_version: string;
	platform: string;
}

export interface Todo {
	id?: string;
	key?: string;
	content: string;
	status: string;
	active_form: string;
	depends_on?: string[];
	evidence_checks?: string[];
	evidence_paths?: string[];
}

export interface Session {
	id: string;
	parent_session_id: string;
	title: string;
	message_count: number;
	prompt_tokens: number;
	completion_tokens: number;
	/** Token totals are estimated rather than provider-reported (v0.104+). */
	estimated_usage?: boolean;
	summary_message_id: string;
	cost: number;
	todos?: Todo[];
	channel?: string;
	created_at: number;
	updated_at: number;
	is_busy: boolean;
	attached_clients: number;
	/**
	 * Session-scoped permission auto-approve tri-state: absent = inherit
	 * the workspace flag, true = auto-approve, false = always prompt.
	 */
	permission_skip?: boolean;
	/** Session-pinned large model; absent = follows the shared selection. */
	model_override?: SelectedModel;
}

/**
 * `GET /workspaces/{id}/agent/sessions/{sid}` response — a session with
 * the agent's busy state and the model its turns actually run on, which
 * may differ from the workspace default when the session pins one
 * (proto.AgentSession; model/model_cfg added in v0.104-fork-275).
 */
export interface AgentSession extends Session {
	model: CatwalkModel;
	model_cfg: SelectedModel;
}

/**
 * One entry of the `GET /workspaces/{id}/lsps` map — a running or known
 * LSP client. Fields beyond the identity are best-effort mirrors of
 * proto.LSPClientInfo; the map key is the client name used in the
 * diagnostics endpoints.
 */
export interface LSPClientInfo {
	name?: string;
	state?: string;
	pid?: number;
	root?: string;
}

/** `GET /workspaces/{id}/lsps/{lsp}/diagnostic-counts` response (v0.104-fork-275+). */
export interface LSPDiagnosticCounts {
	error: number;
	warning: number;
	information: number;
	hint: number;
}

// ---------- Messages ----------

export type MessageRole = "assistant" | "user" | "system" | "tool";

export interface Message {
	id: string;
	role: MessageRole;
	session_id: string;
	parts: ContentPart[];
	model: string;
	/** Display name of the model that produced the message (persisted since v0.100). */
	model_name?: string;
	provider: string;
	prism_model_id?: string;
	prism_model_name?: string;
	/** Prism reasoning effort the router reported for the turn (v0.104-fork-275+). */
	prism_model_effort_id?: string;
	prism_model_effort_name?: string;
	prism_hypercredit_savings?: number;
	prism_dollar_savings?: number;
	created_at: number;
	updated_at: number;
	is_summary_message?: boolean;
}

export interface TextContent {
	text: string;
	hidden?: boolean;
}

export interface ReasoningContent {
	id?: string;
	thinking: string;
	signature?: string;
	thought_signature?: string;
	tool_id?: string;
	started_at?: number;
	finished_at?: number;
}

export interface ToolCall {
	id: string;
	name: string;
	input: string;
	type?: string;
	provider_executed?: boolean;
	finished?: boolean;
	/** Unix ms when the call started (v0.101+). */
	started_at_ms?: number;
}

export interface ToolResult {
	tool_call_id: string;
	name: string;
	content: string;
	data?: string;
	mime_type?: string;
	metadata: string;
	is_error: boolean;
	/** Unix ms when the call finished (v0.101+). */
	finished_at_ms?: number;
}

export interface Finish {
	reason: string;
	time: number;
	message?: string;
	details?: string;
}

export interface ShellCommand {
	command: string;
	output: string;
	exit_code?: number;
}

/** A finished subagent's report back into the parent's transcript (v0.101+). */
export interface SubAgentReport {
	/** The subagent's friendly name (e.g. "Ada"). */
	label: string;
	output: string;
	failed?: boolean;
	model?: string;
	/** Background shell id when a finished job sent the report (v0.104-fork-275+). */
	job?: string;
}

export type ContentPart =
	| { type: "text"; data: TextContent }
	| { type: "reasoning"; data: ReasoningContent }
	| { type: "tool_call"; data: ToolCall }
	| { type: "tool_result"; data: ToolResult }
	| { type: "finish"; data: Finish }
	| { type: "shell_command"; data: ShellCommand }
	| { type: "sub_agent_report"; data: SubAgentReport }
	| { type: "image_url"; data: { url: string; detail?: string } }
	| { type: "binary"; data: unknown }
	| { type: string; data: unknown };

// ---------- Agent ----------

export interface AgentMessage {
	session_id: string;
	prompt: string;
	run_id?: string;
	hidden_user_message?: boolean;
	// v0.104 removed the client-writable channel binding: channel origin is
	// assigned only by crush's server-side MCP channel injection path.
}

export interface AgentInfo {
	is_busy: boolean;
	is_ready: boolean;
	model: CatwalkModel;
	model_cfg: SelectedModel;
	/** Active shared main agent ("coder" or "plan"), empty until ready (v0.104+). */
	main_agent?: string;
}

export interface AgentEvent {
	type: "error" | "response" | "summarize";
	message: Message;
	error?: string;
	run_id?: string;
	/** Provider that needs reauthentication — set on error events (v0.101+). */
	provider_id?: string;
	session_id?: string;
	session_title?: string;
	progress?: string;
	done?: boolean;
	aws_sso_command?: string;
	aws_sso_url?: string;
}

// ---------- Models & providers ----------

/** catwalk v3 `reasoning` object — "always" | "never" | "toggleable". */
export interface CatwalkReasoning {
	thinking?: string;
	effort_levels?: { value: string; display: string }[];
	default_effort_level?: string;
}

export interface CatwalkPricing {
	input?: number;
	output?: number;
	cache_create?: number;
	cache_hit?: number;
}

export interface CatwalkModel {
	id: string;
	name: string;
	provider?: string;
	type?: string;
	pricing?: CatwalkPricing;
	context_window?: number;
	default_max_tokens?: number;
	/** catwalk v3 wire shape (crush ≥ v0.101-era merge). */
	reasoning?: CatwalkReasoning;
	capabilities?: { vision?: boolean; audio?: boolean };
	max_attachments?: number;
	options?: Record<string, unknown>;
	/**
	 * v2 flat fields — the stable wire DTO (crush #533) derives them
	 * from the v3 fields above and keeps them frozen for compatibility;
	 * a raw-v2 crush sends only these.
	 */
	can_reason?: boolean;
	reasoning_levels?: string[];
	default_reasoning_effort?: string;
	supports_attachments?: boolean;
	cost_per_1m_in?: number;
	cost_per_1m_out?: number;
	cost_per_1m_in_cached?: number;
	cost_per_1m_out_cached?: number;
}

/**
 * Stable `/providers` wire DTO (proto.Provider). Despite the historical
 * type name, this is catalog data, not the crushrc ProviderConfig block.
 */
export interface ProviderConfig {
	id: string;
	name: string;
	api_key?: string;
	api_endpoint?: string;
	type?: string;
	default_large_model_id?: string;
	default_small_model_id?: string;
	models?: CatwalkModel[];
	default_headers?: Record<string, string>;
	session_affinity_header?: string;
}

export type SelectedModelType = "large" | "small";

/** Scope is an int on the wire: 0 = global, 1 = workspace. */
export type ConfigScope = 0 | 1;

export interface SelectedModel {
	model: string;
	provider: string;
	reasoning_effort?: string;
	think?: boolean;
	max_tokens?: number;
	temperature?: number;
	top_p?: number;
	top_k?: number;
	frequency_penalty?: number;
	presence_penalty?: number;
	provider_options?: Record<string, unknown>;
}

export interface ConfigModelRequest {
	scope: ConfigScope;
	model_type: SelectedModelType;
	model: SelectedModel;
}

/** Minimal projection of crush's config.Config used by the UI. */
export interface CrushConfig {
	agents?: Record<string, { name?: string; description?: string; model?: string }>;
	models?: Partial<Record<SelectedModelType, SelectedModel>>;
	recent_models?: Partial<Record<SelectedModelType, SelectedModel[]>>;
	options?: {
		/** Skill names disabled in the global config (all repos). */
		disabled_skills?: string[];
	};
}

// ---------- Permissions & questions ----------

export type PermissionAction = "allow" | "allow_session" | "deny";

export interface PermissionRequest {
	id: string;
	session_id: string;
	tool_call_id: string;
	tool_name: string;
	description: string;
	action: string;
	params: unknown;
	path: string;
	/** Why crush classifies the action as dangerous, when it does. */
	danger?: string;
}

export interface PermissionGrant {
	permission: PermissionRequest;
	action: PermissionAction;
}

export interface PermissionNotification {
	session_id?: string;
	tool_call_id: string;
	granted: boolean;
	denied: boolean;
	cancelled?: boolean;
}

export interface PermissionSkipRequest {
	/** Workspace scope rejects null; session scope sends null to inherit. */
	skip: boolean | null;
}

/** Workspace-level permission enforcement — replaced the `skip` bool in v0.99.1. */
export type WorkspacePermissionMode = "normal" | "yolo" | "sysadmin";

/** Body for `POST /workspaces/{id}/permissions/mode`. */
export interface PermissionSetModeRequest {
	mode: WorkspacePermissionMode;
}

/** Sets or clears a session's large-model override; null = inherit. */
export interface SessionModelRequest {
	model: SelectedModel | null;
}

/**
 * Body for `POST /workspaces/{id}/agent/sessions/{sid}/model`
 * (v0.104-fork-275+) — an ephemeral in-memory pin that outranks the
 * persisted override for the life of the server process and writes no
 * durable state. Applies to the next run in the session.
 */
export interface AgentSetSessionModelRequest {
	model: SelectedModel;
}

export type QuestionType = "yes_no" | "single_choice" | "multi_choice" | "free_text";

export interface QuestionChoice {
	id: string;
	label: string;
	description?: string;
}

export interface QuestionItem {
	id: string;
	type: QuestionType;
	label?: string;
	question: string;
	description?: string;
	choices?: QuestionChoice[];
}

export interface QuestionRequest {
	id: string;
	session_id: string;
	tool_call_id: string;
	questions: QuestionItem[];
	confirm_title?: string;
	confirm_description?: string;
}

export interface QuestionResponseItem {
	request_id: string;
	selected_ids?: string[];
	fill_in_text?: string;
	yes?: boolean;
	notes?: Record<string, string>;
}

export interface QuestionAnswer {
	batch_request_id: string;
	responses: QuestionResponseItem[];
}

/**
 * Body for `POST /workspaces/{id}/questions/cancel`. Optional on the
 * wire — without it crush cancels the only pending batch, and nothing
 * when several are pending; always send it once a batch id is known.
 */
export interface QuestionCancel {
	batch_request_id: string;
}

export interface QuestionNotification {
	batch_id: string;
	session_id: string;
}

// ---------- Project init ----------

export interface ProjectNeedsInitResponse {
	needs_init: boolean;
}

export interface ProjectInitPromptResponse {
	prompt: string;
}

// ---------- Shell ----------

export interface ShellCommandRequest {
	session_id: string;
	command: string;
	term_width?: number;
	/** True when this command is the session's first message, so crush titles it (v0.104+). */
	is_first_message?: boolean;
}

export interface ShellCommandResponse {
	output: string;
	exit_code: number;
}

// ---------- Skills ----------

/** A visible skill (`GET /workspaces/{id}/skills`, proto.SkillInfo). */
export interface SkillInfo {
	id: string;
	name: string;
	description: string;
	label: string;
	source: string;
	user_invocable: boolean;
}

/** `POST /workspaces/{id}/skills/read` response (proto.ReadSkillResponse). */
export interface ReadSkillResponse {
	/** base64-encoded raw file content on the wire. */
	content: string;
	result: { name: string; description: string };
}

/** Toggle body for the skills disabled/config-disabled endpoints. */
export interface SkillSetDisabledRequest {
	name: string;
	disabled: boolean;
}

/** `skills_event` SSE payload. */
export interface SkillsEvent {
	states: SkillState[];
}

// ---------- Client presence ----------

/**
 * `client_session` SSE payload — which session another client of the
 * same workspace is viewing. Powers "also viewing" indicators.
 */
export interface ClientSession {
	client_id: string;
	session_id: string;
}

// ---------- SSE event envelope ----------

export type EventPayloadType =
	| "message"
	| "session"
	| "agent_event"
	| "permission_request"
	| "permission_notification"
	| "permissions_skip_changed"
	| "permission_mode_changed"
	| "question_batch_request"
	| "question_batch_notification"
	| "run_complete"
	| "config_changed"
	| "update_available"
	| "lsp_event"
	| "mcp_event"
	| "file"
	| "skills_event"
	| "tool_progress"
	| "client_session"
	| "host_theme"
	| "pinentry_prompt_request"
	| "pinentry_prompt_notification"
	| "ssh_prompt_request"
	| "ssh_prompt_notification";

export interface EventPayload {
	type: EventPayloadType | string;
	payload: unknown;
}

/** Live, display-only output for a running shell/job tool call (v0.104+). */
export interface ToolProgress {
	session_id: string;
	tool_call_id: string;
	shell_id?: string;
	output: string;
}

export interface RunComplete {
	session_id: string;
	run_id?: string;
	message_id: string;
	text?: string;
	error?: string;
	cancelled?: boolean;
}

export interface ResolvedResponse {
	resolved: boolean;
}

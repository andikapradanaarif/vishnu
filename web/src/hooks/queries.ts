import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { authClient, projectsClient } from "@/services/api";
import { useCrushClients } from "@/hooks/useCrushClients";
import { pendingStore } from "@/services/pendingStore";
import type {
	AgentMessage,
	CreateProjectRequest,
	PermissionAction,
	PermissionRequest,
	Project,
	QuestionAnswer,
	ResolvedResponse,
	SelectedModel,
	SelectedModelType,
} from "@vishnu/api-contract";

export const queryKeys = {
	me: ["auth", "me"] as const,
	projects: ["projects"] as const,
	projectWorkspace: (pid: string) => ["projects", pid, "workspace"] as const,
	workspaces: ["workspaces"] as const,
	sessions: (wid: string) => ["sessions", wid] as const,
	messages: (wid: string, sid: string) => ["messages", wid, sid] as const,
	messagesFor: (wid: string) => ["messages", wid] as const,
	agent: (wid: string) => ["agent", wid] as const,
	providers: (wid: string) => ["providers", wid] as const,
	config: (wid: string) => ["config", wid] as const,
	skills: (wid: string) => ["skills", wid] as const,
	skillsDisabled: (wid: string) => ["skills-disabled", wid] as const,
	skillsEnabled: (wid: string) => ["skills-enabled", wid] as const,
	permissionsSkip: (wid: string) => ["permissions-skip", wid] as const,
	crushVersion: (pid: string) => ["crush-version", pid] as const,
	pendingPermissions: (wid: string, sid?: string) =>
		sid ? (["pending-permissions", wid, sid] as const) : (["pending-permissions", wid] as const),
	needsInit: (wid: string) => ["needs-init", wid] as const,
	agentSession: (wid: string, sid: string) => ["agent", wid, "sessions", sid] as const,
	runningJobs: (wid: string, sid: string) => ["jobs-running", wid, sid] as const,
	lspDiagnostics: (wid: string) => ["lsp-diagnostics", wid] as const,
};

// ---------- Vishnu control plane ----------

export function useMe() {
	return useQuery({
		queryKey: queryKeys.me,
		queryFn: () => authClient.me(),
		retry: false,
		staleTime: 30_000,
	});
}

export function useRequestOtp() {
	return useMutation({
		mutationKey: ["auth", "request-otp"],
		mutationFn: (email: string) => authClient.requestOtp(email),
	});
}

export function useVerify() {
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["auth", "verify"],
		mutationFn: ({ email, code }: { email: string; code: string }) =>
			authClient.verify(email, code),
		onSuccess: (user) => qc.setQueryData(queryKeys.me, user),
	});
}

export function useLogout() {
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["auth", "logout"],
		mutationFn: () => authClient.logout(),
		// Drop the session locally no matter what the server says — a
		// failed or hung logout must not leave the app half-signed-in.
		// Writing null (instead of removing the query) sends the app to
		// the login screen immediately without a refetch flash.
		onSettled: () => qc.setQueryData(queryKeys.me, null),
	});
}

export function useProjects() {
	return useQuery({
		queryKey: queryKeys.projects,
		queryFn: () => projectsClient.list(),
		// Clone rows flip asynchronously; keep the list fresh until the
		// server has finished cloning.
		refetchInterval: (query) =>
			query.state.data?.some((project) => project.status === "cloning") ? 2000 : false,
	});
}

export function useCreateProject() {
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["projects", "create"],
		mutationFn: (req: CreateProjectRequest) => projectsClient.create(req),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.projects }),
	});
}

export function useDeleteProject() {
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["projects", "delete"],
		mutationFn: (id: string) => projectsClient.delete(id),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.projects }),
	});
}

export function useProjectWorkspace(projectId: string | undefined) {
	return useQuery({
		queryKey: queryKeys.projectWorkspace(projectId ?? ""),
		queryFn: () => projectsClient.workspace(projectId!),
		enabled: !!projectId,
		staleTime: 0,
		retry: 1,
	});
}

// ---------- Crush queries ----------

export function useWorkspaces() {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.workspaces,
		queryFn: () => clients.workspacesClient.list(),
	});
}

export function useSessions(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.sessions(wid ?? ""),
		queryFn: () => clients.sessionsClient.list(wid!),
		enabled: !!wid,
		refetchInterval: 30_000,
	});
}

export function useMessages(wid: string | undefined, sid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.messages(wid ?? "", sid ?? ""),
		queryFn: ({ signal }) => clients.sessionsClient.messages(wid!, sid!, signal),
		enabled: !!wid && !!sid,
		gcTime: 0,
	});
}

export function useAgentInfo(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.agent(wid ?? ""),
		queryFn: () => clients.agentClient.info(wid!),
		enabled: !!wid,
	});
}

export function useProviders(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.providers(wid ?? ""),
		queryFn: () => clients.configClient.providers(wid!),
		enabled: !!wid,
	});
}

export function useConfig(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.config(wid ?? ""),
		queryFn: () => clients.configClient.get(wid!),
		enabled: !!wid,
	});
}

/** `GET /workspaces/{id}/skills` — the skills currently visible to the agent. */
export function useSkills(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.skills(wid ?? ""),
		queryFn: () => clients.skillsClient.list(wid!),
		enabled: !!wid,
	});
}

/** Repo-scoped skill overrides — names, not full SkillInfo records. */
export function useSkillRepoToggles(wid: string | undefined) {
	const clients = useCrushClients();
	const disabled = useQuery({
		queryKey: queryKeys.skillsDisabled(wid ?? ""),
		queryFn: () => clients.skillsClient.disabled(wid!),
		enabled: !!wid,
	});
	const enabled = useQuery({
		queryKey: queryKeys.skillsEnabled(wid ?? ""),
		queryFn: () => clients.skillsClient.enabled(wid!),
		enabled: !!wid,
	});
	return { disabled, enabled };
}

/**
 * `POST /workspaces/{id}/skills/disabled` — repo-scope a skill on/off.
 * `disabled:false` re-enables: it lands in the repo's enabled-override
 * list when the skill is config-disabled, otherwise it just clears a
 * repo disable.
 */
export function useSetSkillDisabled(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation<void, Error, { name: string; disabled: boolean }>({
		mutationKey: ["skills", "set-disabled"],
		mutationFn: ({ name, disabled }) => clients.skillsClient.setDisabled(wid!, name, disabled),
		onSettled: () => {
			qc.invalidateQueries({ queryKey: queryKeys.skills(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.skillsDisabled(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.skillsEnabled(wid!) });
		},
	});
}

/**
 * `POST /workspaces/{id}/skills/config-disabled` — toggle a skill in the
 * global config (`options.disabled_skills`), affecting every repo.
 */
export function useSetSkillConfigDisabled(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation<void, Error, { name: string; disabled: boolean }>({
		mutationKey: ["skills", "set-config-disabled"],
		mutationFn: ({ name, disabled }) =>
			clients.skillsClient.setConfigDisabled(wid!, name, disabled),
		onSettled: () => {
			qc.invalidateQueries({ queryKey: queryKeys.skills(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.skillsDisabled(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.skillsEnabled(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.config(wid!) });
		},
	});
}

export function usePermissionsSkip(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.permissionsSkip(wid ?? ""),
		queryFn: () => clients.permissionsClient.getSkip(wid!),
		enabled: !!wid,
	});
}

export function useNeedsInit(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.needsInit(wid ?? ""),
		queryFn: () => clients.workspacesClient.needsInit(wid!),
		enabled: !!wid,
	});
}

/**
 * `GET /version` — build info of the bound project's crush child.
 * Project-scoped, not workspace-scoped, so the key carries the pid.
 */
export function useCrushVersion(pid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.crushVersion(pid ?? ""),
		queryFn: () => clients.serverClient.version(),
		enabled: !!pid,
		staleTime: 60_000,
	});
}

/**
 * `GET …/agent/sessions/{sid}` — the session's agent view, including the
 * model its turns actually run on (`model_cfg`, v0.104-fork-275+). On an
 * older crush the additive fields are simply absent, so consumers fall
 * back to the locally derived model.
 */
export function useAgentSession(wid: string | undefined, sid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.agentSession(wid ?? "", sid ?? ""),
		queryFn: () => clients.agentClient.getSession(wid!, sid!),
		enabled: !!wid && !!sid,
	});
}

/**
 * `GET …/agent/sessions/{sid}/jobs/running` — bare count of background
 * shells the agent has running for the session tree (v0.104-fork-275+).
 * Polled while the room is open: jobs finish on their own schedule, and
 * there is no lifecycle event for them. `retry:false` + error-tolerant —
 * an older crush 404s the endpoint and the count simply never appears.
 */
export function useRunningJobs(wid: string | undefined, sid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.runningJobs(wid ?? "", sid ?? ""),
		queryFn: () => clients.agentClient.runningJobs(wid!, sid!),
		enabled: !!wid && !!sid,
		refetchInterval: 15_000,
		retry: false,
	});
}

export interface LspDiagnosticSummary {
	error: number;
	warning: number;
	information: number;
	hint: number;
	/** Number of LSP clients the counts were aggregated over. */
	clients: number;
}

/**
 * Workspace-wide diagnostic totals, aggregated across every LSP client
 * the server reports. The counts endpoint is per-client with no
 * workspace roll-up (v0.104-fork-275+), so the fan-out happens here.
 * Older crushes lack the endpoints entirely — the summary stays absent.
 */
export function useLspDiagnosticSummary(wid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.lspDiagnostics(wid ?? ""),
		queryFn: async (): Promise<LspDiagnosticSummary> => {
			const infos = await clients.lspClient.list(wid!);
			const names = Object.keys(infos);
			const counts = await Promise.all(
				names.map((name) => clients.lspClient.diagnosticCounts(wid!, name).catch(() => null)),
			);
			const summary: LspDiagnosticSummary = {
				error: 0,
				warning: 0,
				information: 0,
				hint: 0,
				clients: 0,
			};
			for (const count of counts) {
				if (!count) continue;
				summary.clients++;
				summary.error += count.error ?? 0;
				summary.warning += count.warning ?? 0;
				summary.information += count.information ?? 0;
				summary.hint += count.hint ?? 0;
			}
			return summary;
		},
		enabled: !!wid,
		refetchInterval: 30_000,
		retry: false,
	});
}

// ---------- Mutations ----------

export function useCreateSession(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["sessions", "create"],
		mutationFn: (title?: string) => clients.sessionsClient.create(wid!, title),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.sessions(wid!) }),
	});
}

export function useDeleteSession(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["sessions", "delete"],
		mutationFn: (sid: string) => clients.sessionsClient.delete(wid!, sid),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.sessions(wid!) }),
	});
}

export function useSendPrompt(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation({
		mutationKey: ["agent", "send"],
		mutationFn: (msg: AgentMessage) => clients.agentClient.sendPrompt(wid!, msg),
		onSuccess: (_d, msg) => pendingStore.setBusy(msg.session_id, true),
	});
}

export function useCancelRun(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation({
		mutationKey: ["agent", "cancel"],
		mutationFn: (sid: string) => clients.agentClient.cancelRun(wid!, sid),
		onSuccess: (_d, sid) => pendingStore.setBusy(sid, false),
	});
}

export function useSetMainAgent(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["agent", "set-main"],
		mutationFn: (agentId: string) => clients.agentClient.setMain(wid!, agentId),
		onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.agent(wid!) }),
	});
}

/**
 * `PUT /api/projects/{id}/agent` — the persisted main agent. Crush keeps
 * its coordinator on the coder default for every child start, so vishnu
 * stores the choice and replays it whenever it ensures the workspace.
 */
export function useSetProjectAgent(wid: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["projects", "agent"],
		mutationFn: ({ id, agent }: { id: string; agent: string }) =>
			projectsClient.setAgent(id, agent),
		onSuccess: (project) => {
			qc.setQueryData<Project[]>(queryKeys.projects, (old) =>
				old?.map((p) => (p.id === project.id ? project : p)),
			);
			qc.invalidateQueries({ queryKey: queryKeys.agent(wid!) });
		},
	});
}

export function useGrantPermission(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation<
		ResolvedResponse,
		Error,
		{ permission: PermissionRequest; action: PermissionAction }
	>({
		mutationKey: ["permissions", "grant"],
		mutationFn: ({ permission, action }) =>
			clients.permissionsClient.grant(wid!, permission, action),
		onSuccess: (d, { permission }) => {
			pendingStore.removePermission(permission.tool_call_id);
			// resolved:false means the waiter was already gone — the run
			// died while the card sat on screen. Refetch so is_busy
			// reconciliation drops the spinner right away instead of on
			// the next poll.
			if (!d.resolved && wid) {
				qc.invalidateQueries({ queryKey: queryKeys.sessions(wid) });
				qc.invalidateQueries({ queryKey: queryKeys.messages(wid, permission.session_id) });
			}
		},
	});
}

export function useAnswerQuestions(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation<ResolvedResponse, Error, QuestionAnswer>({
		mutationKey: ["questions", "answer"],
		mutationFn: (answer) => clients.questionsClient.answer(wid!, answer),
		onSuccess: (_d, answer) => pendingStore.removeQuestion(answer.batch_request_id),
	});
}

export function useCancelQuestions(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation<ResolvedResponse, Error, string>({
		mutationKey: ["questions", "cancel"],
		mutationFn: (batchId) => clients.questionsClient.cancel(wid!, batchId),
		onSuccess: (_d, batchId) => pendingStore.removeQuestion(batchId),
	});
}

export function useSetModel(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation<void, Error, { modelType: SelectedModelType; model: SelectedModel }, unknown>({
		mutationKey: ["config", "set-model"],
		mutationFn: async ({ modelType, model }) => {
			await clients.configClient.setModel(wid!, modelType, model);
			// config/model only persists the selection — the coordinator's
			// live model (what GET /agent reports) is rebuilt by agent/update.
			await clients.agentClient.updateModel(wid!);
		},
		onSettled: () => {
			qc.invalidateQueries({ queryKey: queryKeys.agent(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.config(wid!) });
		},
	});
}

/**
 * `POST .../sessions/{sid}/model` — pin this room's large model without
 * touching the shared config. `null` clears the pin so the session
 * follows the workspace default again. Applies to the next run.
 */
export function useSetSessionModel(wid: string | undefined, sid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["sessions", "set-model"],
		mutationFn: async (model: SelectedModel | null) => {
			await clients.sessionsClient.setModel(wid!, sid!, model);
			// The ephemeral in-memory pin (fork-275+) outranks the persisted
			// override — writing both is what makes the pick apply when the
			// session is already pinned, e.g. by a TUI on the same server.
			// Best-effort: older crushes 404 the endpoint, and there is no
			// ephemeral state to clear when inheriting (pin lifetime = the
			// server process).
			if (model) {
				await clients.agentClient.pinSessionModel(wid!, sid!, model).catch(() => {});
			}
		},
		onSettled: () => {
			qc.invalidateQueries({ queryKey: queryKeys.sessions(wid!) });
			qc.invalidateQueries({ queryKey: queryKeys.agentSession(wid!, sid!) });
		},
	});
}

/**
 * `/init` — fetch the project's init prompt, dispatch it as a normal
 * agent run, then mark the workspace initialized. Needs a session id to
 * run under, so the caller passes the current session.
 */
export function useInitProject(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["project", "init"],
		mutationFn: async (sid: string) => {
			const { prompt } = await clients.workspacesClient.initPrompt(wid!);
			await clients.agentClient.sendPrompt(wid!, {
				session_id: sid,
				prompt,
				run_id: crypto.randomUUID(),
			});
			await clients.workspacesClient.markInitialized(wid!);
			return sid;
		},
		onSuccess: (sid) => {
			pendingStore.setBusy(sid, true);
			qc.invalidateQueries({ queryKey: queryKeys.needsInit(wid!) });
		},
	});
}

/** `/summarize` — compact the current session. */
export function useSummarize(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation({
		mutationKey: ["agent", "summarize"],
		mutationFn: (sid: string) => clients.agentClient.summarize(wid!, sid),
	});
}

/** `/shell <cmd>` — run a shell command in the workspace. */
export function useRunShell(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation({
		mutationKey: ["agent", "shell"],
		mutationFn: ({
			sid,
			command,
			isFirstMessage,
		}: {
			sid: string;
			command: string;
			isFirstMessage?: boolean;
		}) => clients.agentClient.runShell(wid!, sid, command, isFirstMessage),
	});
}

/** `/clear` — drop queued prompts for the session. */
export function useClearPrompts(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation({
		mutationKey: ["agent", "clear-prompts"],
		mutationFn: (sid: string) => clients.agentClient.clearPrompts(wid!, sid),
	});
}

export function useSetPermissionsSkip(wid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["permissions", "skip"],
		mutationFn: (skip: boolean) => clients.permissionsClient.setSkip(wid!, skip),
		onMutate: async (skip) => {
			await qc.cancelQueries({ queryKey: queryKeys.permissionsSkip(wid!) });
			const previous = qc.getQueryData<{ skip: boolean }>(queryKeys.permissionsSkip(wid!));
			qc.setQueryData(queryKeys.permissionsSkip(wid!), { skip });
			return { previous };
		},
		onError: (_error, _skip, context) => {
			if (context?.previous) {
				qc.setQueryData(queryKeys.permissionsSkip(wid!), context.previous);
			}
		},
		onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.permissionsSkip(wid!) }),
	});
}

/**
 * `PUT /api/projects/{id}/permissions/skip` — the persisted workspace-wide
 * auto-approve default. vishnu stores it and replays it onto the crush
 * server whenever it ensures the workspace, so closing the tab (which
 * recycles that server) no longer resets the setting.
 */
export function useSetProjectPermissionsSkip(wid: string | undefined) {
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["projects", "permissions", "skip"],
		mutationFn: ({ id, skip }: { id: string; skip: boolean }) =>
			projectsClient.setPermissionSkip(id, skip),
		onSuccess: (project) => {
			qc.setQueryData<Project[]>(queryKeys.projects, (old) =>
				old?.map((p) => (p.id === project.id ? project : p)),
			);
			qc.invalidateQueries({ queryKey: queryKeys.permissionsSkip(wid!) });
		},
	});
}

/** Report the session this tab is viewing (scopes prompt delivery). */
export function useReportCurrentSession(wid: string | undefined) {
	const clients = useCrushClients();
	return useMutation<void, Error, string>({
		mutationKey: ["client", "current-session"],
		mutationFn: (sid) => clients.sessionsClient.setCurrent(wid!, sid),
	});
}

/**
 * `POST .../sessions/{sid}/permissions/skip` — arm or disarm this room's
 * auto-approve override, persisted on the session row. `null` clears the
 * override so the session inherits the workspace flag again.
 */
export function useSetSessionPermissionsSkip(wid: string | undefined, sid: string | undefined) {
	const clients = useCrushClients();
	const qc = useQueryClient();
	return useMutation({
		mutationKey: ["sessions", "permissions", "skip"],
		mutationFn: (skip: boolean | null) =>
			clients.permissionsClient.setSessionSkip(wid!, sid!, skip),
		onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.sessions(wid!) }),
	});
}

/**
 * Authoritative pending-permission list for a session (incl. its
 * sub-agent sessions). Pairs with the SSE-driven pending store: replay
 * re-adds live prompts on reconnect but cannot remove cards whose
 * resolution event was missed — this query is the truth source for
 * both directions. Refetches on mount and when the stream reopens
 * (invalidated in useCrushEvents).
 */
export function usePendingPermissions(wid: string | undefined, sid: string | undefined) {
	const clients = useCrushClients();
	return useQuery({
		queryKey: queryKeys.pendingPermissions(wid!, sid!),
		queryFn: () => clients.permissionsClient.pending(wid!, sid!),
		enabled: !!wid && !!sid,
		staleTime: 0,
	});
}

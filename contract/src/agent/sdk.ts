import { buildPath, type ApiClient } from "../client";
import {
	v1WorkspaceAgent,
	v1WorkspaceAgentMain,
	v1WorkspaceAgentSessionById,
	v1WorkspaceAgentSessionCancel,
	v1WorkspaceAgentSessionJobsRunning,
	v1WorkspaceAgentSessionModel,
	v1WorkspaceAgentSessionPromptsClear,
	v1WorkspaceAgentSessionShell,
	v1WorkspaceAgentSessionSummarize,
	v1WorkspaceAgentUpdate,
} from "../paths";
import type {
	AgentInfo,
	AgentMessage,
	AgentSession,
	AgentSetSessionModelRequest,
	SelectedModel,
	ShellCommandResponse,
} from "../types";

/**
 * SDK client for the `/workspaces/{id}/agent` endpoints — detached runs,
 * cancellation, agent info, and main-agent switching.
 */
export class AgentClient {
	private readonly api: ApiClient;

	constructor(api: ApiClient) {
		this.api = api;
	}

	/**
	 * POST `/workspaces/{id}/agent` — send a prompt. Returns 202; the run
	 * lives server-side and progress arrives over the SSE stream.
	 */
	sendPrompt(workspaceId: string, msg: AgentMessage): Promise<void> {
		return this.api.post<void>(buildPath(v1WorkspaceAgent, { id: workspaceId }), msg);
	}

	/** POST `/workspaces/{id}/agent/sessions/{session_id}/cancel` — stop a run. */
	cancelRun(workspaceId: string, sessionId: string): Promise<void> {
		return this.api.post<void>(
			buildPath(v1WorkspaceAgentSessionCancel, { id: workspaceId, session_id: sessionId }),
		);
	}

	/** GET `/workspaces/{id}/agent` — busy state + selected model. */
	info(workspaceId: string): Promise<AgentInfo> {
		return this.api.get<AgentInfo>(buildPath(v1WorkspaceAgent, { id: workspaceId }));
	}

	/**
	 * POST `/workspaces/{id}/agent/update` — rebuild the coordinator's
	 * models from the persisted config. Required after `config/model`:
	 * the write only persists the selection, so the live agent (and
	 * `GET /agent`) keeps the old model until this runs.
	 */
	updateModel(workspaceId: string): Promise<void> {
		return this.api.post<void>(buildPath(v1WorkspaceAgentUpdate, { id: workspaceId }));
	}

	/** POST `/workspaces/{id}/agent/main` — switch the main agent (coder/plan/task). */
	setMain(workspaceId: string, agentId: string): Promise<void> {
		return this.api.post<void>(buildPath(v1WorkspaceAgentMain, { id: workspaceId }), {
			agent_id: agentId,
		});
	}

	/** POST `/workspaces/{id}/agent/sessions/{session_id}/summarize` — compact the session. */
	summarize(workspaceId: string, sessionId: string): Promise<void> {
		return this.api.post<void>(
			buildPath(v1WorkspaceAgentSessionSummarize, {
				id: workspaceId,
				session_id: sessionId,
			}),
		);
	}

	/**
	 * POST `/workspaces/{id}/agent/sessions/{session_id}/shell` — run a
	 * shell command in the workspace and get `{output, exit_code}` back.
	 */
	runShell(
		workspaceId: string,
		sessionId: string,
		command: string,
		isFirstMessage = false,
	): Promise<ShellCommandResponse> {
		return this.api.post<ShellCommandResponse>(
			buildPath(v1WorkspaceAgentSessionShell, { id: workspaceId, session_id: sessionId }),
			{ session_id: sessionId, command, is_first_message: isFirstMessage },
		);
	}

	/** POST `/workspaces/{id}/agent/sessions/{session_id}/prompts/clear` — drop queued prompts. */
	clearPrompts(workspaceId: string, sessionId: string): Promise<void> {
		return this.api.post<void>(
			buildPath(v1WorkspaceAgentSessionPromptsClear, {
				id: workspaceId,
				session_id: sessionId,
			}),
		);
	}

	/**
	 * GET `/workspaces/{id}/agent/sessions/{session_id}` — session metadata
	 * with the agent's busy state and the model its turns actually run on,
	 * which may differ from the workspace default when the session pins one.
	 */
	getSession(workspaceId: string, sessionId: string): Promise<AgentSession> {
		return this.api.get<AgentSession>(
			buildPath(v1WorkspaceAgentSessionById, { id: workspaceId, session_id: sessionId }),
		);
	}

	/**
	 * POST `/workspaces/{id}/agent/sessions/{session_id}/model` — pin the
	 * session to a model ephemerally (v0.104-fork-275+). In-memory only:
	 * outranks the persisted override for the life of the server process
	 * and writes no durable state. Applies to the next run.
	 */
	pinSessionModel(workspaceId: string, sessionId: string, model: SelectedModel): Promise<void> {
		return this.api.post<void>(
			buildPath(v1WorkspaceAgentSessionModel, { id: workspaceId, session_id: sessionId }),
			{ model } satisfies AgentSetSessionModelRequest,
		);
	}

	/**
	 * GET `/workspaces/{id}/agent/sessions/{session_id}/jobs/running` —
	 * number of background shells the agent has running for the session
	 * tree (v0.104-fork-275+).
	 */
	runningJobs(workspaceId: string, sessionId: string): Promise<number> {
		return this.api.get<number>(
			buildPath(v1WorkspaceAgentSessionJobsRunning, { id: workspaceId, session_id: sessionId }),
		);
	}
}

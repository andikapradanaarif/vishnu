import { useSyncExternalStore } from "react";
import type { PermissionRequest, QuestionRequest } from "@vishnu/api-contract";

/** A provider that reported it needs reauthentication for a session. */
export interface ReauthNotice {
	provider: string;
	/** Verification URL when the flow exposes one (e.g. AWS SSO). */
	url?: string;
}

/**
 * Tiny external store for SSE-driven UI state that doesn't belong in
 * the query cache: pending permission/question prompts, per-session
 * busy flags, and the event-stream connection state.
 */

export type ConnState = "connecting" | "open" | "closed";

export interface PendingState {
	permissions: PermissionRequest[];
	questions: QuestionRequest[];
	busy: Record<string, boolean>;
	/** session_id → provider that needs reauthentication (agent_event errors). */
	reauth: Record<string, ReauthNotice>;
	/** tool_call_id → live shell/job output streaming in while the call runs. */
	toolProgress: Record<string, { sessionId: string; output: string }>;
	/** client_id → session another client of this workspace is viewing. */
	clientSessions: Record<string, string>;
	conn: ConnState;
}

let state: PendingState = {
	permissions: [],
	questions: [],
	busy: {},
	reauth: {},
	toolProgress: {},
	clientSessions: {},
	conn: "connecting",
};

const listeners = new Set<() => void>();

function emit() {
	for (const l of listeners) l();
}

function set(patch: Partial<PendingState>) {
	state = { ...state, ...patch };
	emit();
}

export const pendingStore = {
	subscribe(listener: () => void) {
		listeners.add(listener);
		return () => listeners.delete(listener);
	},
	getSnapshot() {
		return state;
	},

	addPermission(req: PermissionRequest) {
		set({ permissions: [...state.permissions.filter((p) => p.id !== req.id), req] });
	},
	removePermission(toolCallId: string) {
		set({ permissions: state.permissions.filter((p) => p.tool_call_id !== toolCallId) });
	},
	/**
	 * Authoritative reconcile for one session tree against the pending
	 * endpoint's response: upsert live requests and drop stored cards
	 * under `coveredIds` (the session plus its descendants — the
	 * endpoint reports sub-agent requests too) that the server no
	 * longer lists. Cards for other sessions are untouched.
	 */
	reconcilePermissions(coveredIds: ReadonlySet<string>, requests: PermissionRequest[]) {
		const live = new Set(requests.map((r) => r.id));
		const byId = new Map(state.permissions.map((p) => [p.id, p]));
		for (const r of requests) byId.set(r.id, r);
		const next = [...byId.values()].filter((p) => !coveredIds.has(p.session_id) || live.has(p.id));
		if (
			next.length !== state.permissions.length ||
			next.some((p, i) => p !== state.permissions[i])
		) {
			set({ permissions: next });
		}
	},
	addQuestion(req: QuestionRequest) {
		set({ questions: [...state.questions.filter((q) => q.id !== req.id), req] });
	},
	removeQuestion(batchId: string) {
		set({ questions: state.questions.filter((q) => q.id !== batchId) });
	},
	setBusy(sessionId: string, busy: boolean) {
		if (state.busy[sessionId] === busy) return;
		set({ busy: { ...state.busy, [sessionId]: busy } });
	},
	/**
	 * Fold the server's `is_busy` values into the optimistic map and
	 * drop flags for sessions that no longer exist — this is what lets
	 * a run_complete missed while the stream was disconnected (tab
	 * suspended, reconnect, proxy timeout) un-stick the spinner.
	 */
	reconcileBusy(truth: Record<string, boolean>) {
		const busy = { ...state.busy };
		let changed = false;
		for (const [sid, v] of Object.entries(truth)) {
			if (busy[sid] !== v) {
				busy[sid] = v;
				changed = true;
			}
		}
		for (const sid of Object.keys(busy)) {
			if (!(sid in truth) && busy[sid]) {
				delete busy[sid];
				changed = true;
			}
		}
		if (changed) set({ busy });
	},
	setToolProgress(toolCallId: string, sessionId: string, output: string) {
		set({ toolProgress: { ...state.toolProgress, [toolCallId]: { sessionId, output } } });
	},
	/**
	 * Live output is display-only and meaningless once the run settles —
	 * the finished tool result carries the full output. Dropping the
	 * entries also bounds the map when a stream drops mid-run.
	 */
	clearSessionToolProgress(sessionId: string) {
		const entries = Object.entries(state.toolProgress).filter(([, v]) => v.sessionId !== sessionId);
		if (entries.length === Object.keys(state.toolProgress).length) return;
		set({ toolProgress: Object.fromEntries(entries) });
	},
	/** `client_session` events — an empty session id means the client
	    navigated back to the landing screen; a missing client never sends
	    a goodbye, so stale entries simply point at whatever session they
	    last reported (harmless: worst case a stale viewing dot). */
	setClientSession(clientId: string, sessionId: string) {
		if (!clientId) return;
		if (state.clientSessions[clientId] === sessionId) return;
		set({ clientSessions: { ...state.clientSessions, [clientId]: sessionId } });
	},
	clearClientSessions() {
		if (!Object.keys(state.clientSessions).length) return;
		set({ clientSessions: {} });
	},
	setConn(conn: ConnState) {
		set({ conn });
	},
	setReauth(sessionId: string, notice: ReauthNotice) {
		set({ reauth: { ...state.reauth, [sessionId]: notice } });
	},
	clearReauth(sessionId: string) {
		if (!(sessionId in state.reauth)) return;
		const reauth = { ...state.reauth };
		delete reauth[sessionId];
		set({ reauth });
	},
	reset() {
		set({
			permissions: [],
			questions: [],
			busy: {},
			reauth: {},
			toolProgress: {},
			clientSessions: {},
			conn: "connecting",
		});
	},
};

export function usePendingState(): PendingState {
	return useSyncExternalStore(pendingStore.subscribe, pendingStore.getSnapshot);
}

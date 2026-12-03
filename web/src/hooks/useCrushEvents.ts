import { useEffect, useRef } from "react";
import { useRouter } from "@tanstack/react-router";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { pendingStore } from "@/services/pendingStore";
import type {
	AgentEvent,
	ClientSession,
	EventPayload,
	Message,
	PermissionNotification,
	PermissionRequest,
	QuestionNotification,
	QuestionRequest,
	RunComplete,
	Session,
	ToolProgress,
	WorkspacePermissionMode,
} from "@vishnu/api-contract";
import { queryKeys, useSessions } from "@/hooks/queries";
import { useCrushClients } from "@/hooks/useCrushClients";

/**
 * Attaches the workspace SSE stream and fans events out to the query
 * cache + pending store. EventSource auto-reconnects on error.
 *
 * `sessionId` is the session this tab views: it is re-reported on every
 * (re)open because crush drops a lagging client's stream, and pending
 * question batches are only re-delivered to a client that re-registers
 * its current session (permissions have a pending GET; questions don't).
 */
export function useCrushEvents(workspaceId: string | undefined, sessionId?: string) {
	const clients = useCrushClients();
	const queryClient = useQueryClient();
	const router = useRouter();
	const sessions = useSessions(workspaceId);
	const lastHeal = useRef(0);

	// The busy map is optimistic: if the stream drops mid-run (proxy
	// timeout, tab suspend) run_complete is never seen and the flag
	// sticks. Sessions carry crush's computed is_busy, so every list
	// refresh — initial load, reconnect catch-up, session events —
	// resets the map to server truth.
	useEffect(() => {
		if (!sessions.data) return;
		pendingStore.reconcileBusy(Object.fromEntries(sessions.data.map((s) => [s.id, s.is_busy])));
	}, [sessions.data]);

	useEffect(() => {
		if (!workspaceId) return;

		const messageKey = queryKeys.messages(workspaceId, sessionId ?? "");
		// Message events carry complete snapshots. Keep only the newest
		// snapshot per id until the next cache write.
		const snapshots = new Map<string, Message>();
		let flushTimer: ReturnType<typeof setTimeout> | undefined;
		const flushMessages = () => {
			clearTimeout(flushTimer);
			flushTimer = undefined;
			if (!snapshots.size) return;
			queryClient.setQueryData<Message[]>(messageKey, (old) => {
				const messages = new Map(old?.map((message) => [message.id, message]));
				for (const [id, message] of snapshots) messages.set(id, message);
				return [...messages.values()].sort((a, b) => a.created_at - b.created_at);
			});
			snapshots.clear();
		};

		const es = new EventSource(clients.eventsClient.url(workspaceId));
		es.onopen = () => {
			pendingStore.setConn("open");
			// Re-report the viewed session — required after crush closed a
			// lagging stream for pending question batches to be re-delivered.
			// Best-effort: a not-yet-attached client is refused server-side.
			if (sessionId) {
				void clients.sessionsClient.setCurrent(workspaceId, sessionId).catch(() => {});
			}
			// Catch up after a reconnect: runs continue server-side while
			// the tab is suspended, so the stream alone may have missed
			// messages.
			queryClient.invalidateQueries({ queryKey: queryKeys.messagesFor(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.sessions(workspaceId) });
			// Reconcile pending permission cards against server truth —
			// any resolution event missed while disconnected leaves a
			// zombie card only the pending endpoint can clear.
			queryClient.invalidateQueries({ queryKey: queryKeys.pendingPermissions(workspaceId) });
		};
		// EventSource retries on its own; show that as reconnecting
		// instead of a permanent disconnect.
		es.onerror = () => {
			flushMessages();
			pendingStore.setConn("connecting");
			// A workspace dies with its crush child and is re-created under
			// a fresh id — the loader-cached wid then 404s forever. Re-run
			// the route loader (throttled) so a stale wid self-heals.
			if (Date.now() - lastHeal.current > 15_000) {
				lastHeal.current = Date.now();
				void router.invalidate();
			}
		};

		es.onmessage = (evt) => {
			let envelope: EventPayload;
			try {
				envelope = JSON.parse(evt.data) as EventPayload;
			} catch {
				return;
			}
			// Crush wraps every event's entity in a pubsub envelope:
			// {"type":"message","payload":{"type":"created","payload":{…}}}.
			// Unwrap it — the mock server sends the entity un-nested.
			const inner = envelope.payload as { type?: unknown; payload?: unknown };
			const wrapped =
				inner !== null &&
				typeof inner === "object" &&
				(inner.type === "created" || inner.type === "updated" || inner.type === "deleted")
					? inner.payload
					: envelope.payload;
			if (envelope.type === "message") {
				const message = wrapped as Message;
				if (!message?.session_id) return;
				// `/shell` persists its output as a user message, but it is
				// not an agent run and has no run_complete counterpart.
				if (inner?.type !== "deleted" && !isShellCommandOnly(message)) {
					pendingStore.setBusy(message.session_id, true);
				}
				// Other sessions load their history when opened.
				if (message.session_id !== sessionId) return;
				if (inner?.type === "deleted") {
					snapshots.delete(message.id);
					queryClient.setQueryData<Message[]>(messageKey, (old) =>
						old?.filter((entry) => entry.id !== message.id),
					);
				} else {
					snapshots.set(message.id, message);
					flushTimer ??= setTimeout(flushMessages, 50);
				}
				return;
			}
			if (envelope.type === "run_complete") flushMessages();
			dispatch(workspaceId, envelope.type, wrapped, inner?.type, queryClient);
		};

		return () => {
			es.close();
			clearTimeout(flushTimer);
			pendingStore.setConn("closed");
		};
	}, [workspaceId, sessionId, queryClient, clients]);
}

function isShellCommandOnly(message: Message): boolean {
	return (
		message.role === "user" &&
		Array.isArray(message.parts) &&
		message.parts.length > 0 &&
		message.parts.every((part) => part.type === "shell_command")
	);
}

/**
 * Event fan-out, exported for tests: maps one SSE envelope onto the query
 * cache and the pending store. `innerType` is the pubsub wrap verb
 * (created/updated/deleted) when the server nests one.
 */
export function dispatch(
	workspaceId: string,
	type: string,
	payload: unknown,
	innerType: unknown,
	queryClient: QueryClient,
) {
	switch (type) {
		case "session": {
			const s = payload as Session;
			if (!s?.id) break;
			const normalized = { ...s, todos: s.todos ?? [] };
			queryClient.setQueryData<Session[]>(queryKeys.sessions(workspaceId), (old) => {
				const next = old ?? [];
				const i = next.findIndex((x) => x.id === normalized.id);
				if (innerType === "deleted")
					return i === -1 ? next : next.filter((x) => x.id !== normalized.id);
				if (i === -1) return [...next, normalized];
				const copy = [...next];
				copy[i] = { ...copy[i], ...normalized };
				return copy;
			});
			break;
		}
		case "agent_event": {
			const ev = payload as AgentEvent;
			const sid = ev.session_id ?? ev.message?.session_id;
			if (!sid) break;
			if (ev.type === "error" || ev.done) pendingStore.setBusy(sid, false);
			else pendingStore.setBusy(sid, true);
			// Provider auth failures name their provider so the UI can
			// direct a re-login instead of showing a bare error.
			if (ev.type === "error" && ev.provider_id) {
				pendingStore.setReauth(sid, { provider: ev.provider_id, url: ev.aws_sso_url });
			}
			break;
		}
		case "permission_request":
			pendingStore.addPermission(payload as PermissionRequest);
			break;
		case "permission_mode_changed": {
			const mode = (payload as { mode?: WorkspacePermissionMode }).mode;
			if (mode) {
				queryClient.setQueryData(queryKeys.permissionsSkip(workspaceId), {
					skip: mode !== "normal",
				});
			} else {
				queryClient.invalidateQueries({ queryKey: queryKeys.permissionsSkip(workspaceId) });
			}
			break;
		}
		case "permission_notification": {
			// A notification is also emitted when a request is raised
			// (all three outcome flags false) — only a grant/deny, or an
			// abandoned request's cancellation, resolves and removes the card.
			const n = payload as PermissionNotification;
			if (n.granted || n.denied || n.cancelled) pendingStore.removePermission(n.tool_call_id);
			break;
		}
		case "question_batch_request":
			pendingStore.addQuestion(payload as QuestionRequest);
			break;
		case "question_batch_notification":
			pendingStore.removeQuestion((payload as QuestionNotification).batch_id);
			break;
		case "run_complete": {
			const rc = payload as RunComplete;
			pendingStore.setBusy(rc.session_id, false);
			pendingStore.clearSessionToolProgress(rc.session_id);
			// A completed run is proof the provider credentials work again.
			if (!rc.error) pendingStore.clearReauth(rc.session_id);
			queryClient.invalidateQueries({
				queryKey: queryKeys.messages(workspaceId, rc.session_id),
			});
			queryClient.invalidateQueries({ queryKey: queryKeys.sessions(workspaceId) });
			break;
		}
		case "tool_progress": {
			const tp = payload as ToolProgress;
			if (tp?.tool_call_id && typeof tp.output === "string") {
				pendingStore.setToolProgress(tp.tool_call_id, tp.session_id, tp.output);
			}
			break;
		}
		case "client_session": {
			const cs = payload as ClientSession;
			if (cs?.client_id) pendingStore.setClientSession(cs.client_id, cs.session_id ?? "");
			break;
		}
		case "lsp_event":
			queryClient.invalidateQueries({ queryKey: queryKeys.lspDiagnostics(workspaceId) });
			break;
		case "skills_event":
			queryClient.invalidateQueries({ queryKey: queryKeys.skills(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.skillsDisabled(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.skillsEnabled(workspaceId) });
			break;
		case "config_changed":
			queryClient.invalidateQueries({ queryKey: queryKeys.agent(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.providers(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.config(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.permissionsSkip(workspaceId) });
			queryClient.invalidateQueries({ queryKey: queryKeys.needsInit(workspaceId) });
			break;
		default:
			break;
	}
}

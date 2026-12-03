import { beforeEach, describe, expect, it } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { dispatch } from "./useCrushEvents";
import { queryKeys } from "./queries";
import { pendingStore } from "@/services/pendingStore";
import type { Session } from "@vishnu/api-contract";

const WID = "workspace-1";

function qc() {
	return new QueryClient({
		defaultOptions: { queries: { retry: false } },
	});
}

function session(overrides: Partial<Session>): Session {
	return { id: "s1", title: "t", is_busy: false, todos: [], ...overrides } as Session;
}

beforeEach(() => pendingStore.reset());

describe("dispatch session events", () => {
	it("upserts the session into the list cache", () => {
		const client = qc();
		client.setQueryData(queryKeys.sessions(WID), [session({ id: "s1", title: "old" })]);
		dispatch(WID, "session", session({ id: "s1", title: "new" }), "updated", client);
		const list = client.getQueryData<Session[]>(queryKeys.sessions(WID));
		expect(list?.find((s) => s.id === "s1")?.title).toBe("new");
	});

	it("appends unknown sessions and removes deleted ones", () => {
		const client = qc();
		client.setQueryData(queryKeys.sessions(WID), [session({ id: "s1" })]);
		dispatch(WID, "session", session({ id: "s2" }), "created", client);
		expect(client.getQueryData<Session[]>(queryKeys.sessions(WID))).toHaveLength(2);
		dispatch(WID, "session", session({ id: "s2" }), "deleted", client);
		expect(client.getQueryData<Session[]>(queryKeys.sessions(WID))).toHaveLength(1);
	});
});

describe("dispatch permission events", () => {
	const request = {
		id: "perm-1",
		session_id: "s1",
		tool_call_id: "call-1",
		tool: "bash",
	};

	it("raises a card on permission_request", () => {
		dispatch(WID, "permission_request", request, undefined, qc());
		expect(pendingStore.getSnapshot().permissions).toHaveLength(1);
	});

	it("drops the card on a grant/deny/cancel notification", () => {
		dispatch(WID, "permission_request", request, undefined, qc());
		dispatch(
			WID,
			"permission_notification",
			{ tool_call_id: "call-1", granted: true },
			undefined,
			qc(),
		);
		expect(pendingStore.getSnapshot().permissions).toHaveLength(0);
	});

	it("keeps the card when the notification is itself the raise", () => {
		dispatch(WID, "permission_request", request, undefined, qc());
		// All three outcome flags false: this is how crush re-raises a
		// pending request on replay, not a resolution.
		dispatch(
			WID,
			"permission_notification",
			{ tool_call_id: "call-1", granted: false, denied: false, cancelled: false },
			undefined,
			qc(),
		);
		expect(pendingStore.getSnapshot().permissions).toHaveLength(1);
	});
});

describe("dispatch question events", () => {
	it("raises on batch_request and clears on batch_notification", () => {
		dispatch(WID, "question_batch_request", { id: "batch-1", session_id: "s1" }, undefined, qc());
		expect(pendingStore.getSnapshot().questions).toHaveLength(1);
		dispatch(WID, "question_batch_notification", { batch_id: "batch-1" }, undefined, qc());
		expect(pendingStore.getSnapshot().questions).toHaveLength(0);
	});
});

describe("dispatch run_complete", () => {
	it("clears busy and the session's live tool output", () => {
		pendingStore.setBusy("s1", true);
		pendingStore.setToolProgress("call-1", "s1", "output");
		pendingStore.setToolProgress("call-2", "s2", "other");
		dispatch(WID, "run_complete", { session_id: "s1", message_id: "m1" }, undefined, qc());
		expect(pendingStore.getSnapshot().busy.s1).toBe(false);
		expect(pendingStore.getSnapshot().toolProgress["call-1"]).toBeUndefined();
		expect(pendingStore.getSnapshot().toolProgress["call-2"]).toBeDefined();
	});

	it("clears the reauth notice on a clean finish but keeps it on error", () => {
		pendingStore.setReauth("s1", { provider: "openai" });
		dispatch(WID, "run_complete", { session_id: "s1", message_id: "m1" }, undefined, qc());
		expect(pendingStore.getSnapshot().reauth.s1).toBeUndefined();

		pendingStore.setReauth("s1", { provider: "openai" });
		dispatch(
			WID,
			"run_complete",
			{ session_id: "s1", message_id: "m1", error: "boom" },
			undefined,
			qc(),
		);
		expect(pendingStore.getSnapshot().reauth.s1).toBeDefined();
	});
});

describe("dispatch agent_event", () => {
	it("marks the session busy while running and idle when done", () => {
		dispatch(WID, "agent_event", { session_id: "s1", type: "response" }, undefined, qc());
		expect(pendingStore.getSnapshot().busy.s1).toBe(true);
		dispatch(
			WID,
			"agent_event",
			{ session_id: "s1", type: "response", done: true },
			undefined,
			qc(),
		);
		expect(pendingStore.getSnapshot().busy.s1).toBe(false);
	});

	it("records provider reauth notices from error events", () => {
		dispatch(
			WID,
			"agent_event",
			{ session_id: "s1", type: "error", provider_id: "aws", aws_sso_url: "https://x" },
			undefined,
			qc(),
		);
		const notice = pendingStore.getSnapshot().reauth.s1;
		expect(notice?.provider).toBe("aws");
		expect(notice?.url).toBe("https://x");
	});
});

describe("dispatch tool_progress and client_session", () => {
	it("stores live tool output keyed by tool call", () => {
		dispatch(
			WID,
			"tool_progress",
			{ tool_call_id: "call-1", session_id: "s1", output: "live" },
			undefined,
			qc(),
		);
		expect(pendingStore.getSnapshot().toolProgress["call-1"]?.output).toBe("live");
	});

	it("ignores malformed progress payloads", () => {
		dispatch(WID, "tool_progress", { session_id: "s1" }, undefined, qc());
		expect(pendingStore.getSnapshot().toolProgress).toEqual({});
	});

	it("tracks other clients' viewed sessions", () => {
		dispatch(WID, "client_session", { client_id: "c1", session_id: "s1" }, undefined, qc());
		expect(pendingStore.getSnapshot().clientSessions.c1).toBe("s1");
	});
});

describe("dispatch permission_mode_changed", () => {
	it("maps non-normal modes to skip truthy in the cache", () => {
		const client = qc();
		dispatch(WID, "permission_mode_changed", { mode: "sysadmin" }, undefined, client);
		expect(client.getQueryData<{ skip: boolean }>(queryKeys.permissionsSkip(WID))?.skip).toBe(true);
		dispatch(WID, "permission_mode_changed", { mode: "normal" }, undefined, client);
		expect(client.getQueryData<{ skip: boolean }>(queryKeys.permissionsSkip(WID))?.skip).toBe(
			false,
		);
	});
});

import { beforeEach, describe, expect, it } from "bun:test";
import { pendingStore } from "./pendingStore";
import type { PermissionRequest, QuestionRequest } from "@vishnu/api-contract";

function permission(overrides: Partial<PermissionRequest>): PermissionRequest {
	return {
		id: "perm-1",
		session_id: "session-1",
		tool_call_id: "call-1",
		tool: "bash",
		path: "/tmp",
		action: "execute",
		...overrides,
	} as PermissionRequest;
}

describe("pendingStore permissions", () => {
	beforeEach(() => pendingStore.reset());

	it("adds and deduplicates cards by id", () => {
		pendingStore.addPermission(permission({ id: "a" }));
		pendingStore.addPermission(permission({ id: "a" }));
		pendingStore.addPermission(permission({ id: "b" }));
		expect(pendingStore.getSnapshot().permissions.map((p) => p.id)).toEqual(["a", "b"]);
	});

	it("removes cards by tool_call_id", () => {
		pendingStore.addPermission(permission({ id: "a", tool_call_id: "call-a" }));
		pendingStore.addPermission(permission({ id: "b", tool_call_id: "call-b" }));
		pendingStore.removePermission("call-a");
		expect(pendingStore.getSnapshot().permissions.map((p) => p.id)).toEqual(["b"]);
	});

	it("reconciles against server truth for covered sessions only", () => {
		// A card for the viewed session tree, a card for another session,
		// and one zombie the server no longer lists.
		pendingStore.addPermission(permission({ id: "live", session_id: "s1", tool_call_id: "c1" }));
		pendingStore.addPermission(permission({ id: "zombie", session_id: "s1", tool_call_id: "c2" }));
		pendingStore.addPermission(permission({ id: "other", session_id: "s2", tool_call_id: "c3" }));

		pendingStore.reconcilePermissions(new Set(["s1", "s1-child"]), [
			permission({ id: "live", session_id: "s1", tool_call_id: "c1" }),
		]);

		const ids = pendingStore.getSnapshot().permissions.map((p) => p.id);
		expect(ids).toContain("live");
		expect(ids).not.toContain("zombie");
		expect(ids).toContain("other");
	});

	it("reconcile upserts cards the server still lists", () => {
		pendingStore.reconcilePermissions(new Set(["s1"]), [
			permission({ id: "fresh", session_id: "s1", tool_call_id: "c9" }),
		]);
		expect(pendingStore.getSnapshot().permissions.map((p) => p.id)).toEqual(["fresh"]);
	});
});

describe("pendingStore questions", () => {
	beforeEach(() => pendingStore.reset());

	it("adds and removes question batches", () => {
		const batch = { id: "batch-1", session_id: "s1" } as QuestionRequest;
		pendingStore.addQuestion(batch);
		expect(pendingStore.getSnapshot().questions).toHaveLength(1);
		pendingStore.removeQuestion("batch-1");
		expect(pendingStore.getSnapshot().questions).toHaveLength(0);
	});
});

describe("pendingStore busy reconciliation", () => {
	beforeEach(() => pendingStore.reset());

	it("un-sticks optimistic flags the server contradicts", () => {
		// The run_complete was missed while disconnected: the optimistic
		// flag says busy, the server's is_busy says otherwise.
		pendingStore.setBusy("s1", true);
		pendingStore.reconcileBusy({ s1: false });
		expect(pendingStore.getSnapshot().busy.s1).toBe(false);
	});

	it("drops flags for sessions that no longer exist", () => {
		pendingStore.setBusy("deleted-session", true);
		pendingStore.reconcileBusy({ s1: false });
		expect(pendingStore.getSnapshot().busy["deleted-session"]).toBeUndefined();
	});

	it("keeps busy flags the server confirms", () => {
		pendingStore.setBusy("s1", true);
		pendingStore.reconcileBusy({ s1: true });
		expect(pendingStore.getSnapshot().busy.s1).toBe(true);
	});
});

describe("pendingStore tool progress", () => {
	beforeEach(() => pendingStore.reset());

	it("tracks live output per tool call and clears per session", () => {
		pendingStore.setToolProgress("call-1", "s1", "half of the output");
		pendingStore.setToolProgress("call-2", "s2", "other session output");
		expect(pendingStore.getSnapshot().toolProgress["call-1"]?.output).toBe("half of the output");

		pendingStore.clearSessionToolProgress("s1");
		expect(pendingStore.getSnapshot().toolProgress["call-1"]).toBeUndefined();
		expect(pendingStore.getSnapshot().toolProgress["call-2"]?.output).toBe("other session output");
	});
});

describe("pendingStore client sessions", () => {
	beforeEach(() => pendingStore.reset());

	it("tracks which session a client views", () => {
		pendingStore.setClientSession("client-a", "s1");
		expect(pendingStore.getSnapshot().clientSessions["client-a"]).toBe("s1");
	});

	it("ignores empty client ids", () => {
		pendingStore.setClientSession("", "s1");
		expect(pendingStore.getSnapshot().clientSessions).toEqual({});
	});
});

describe("pendingStore reauth notices", () => {
	beforeEach(() => pendingStore.reset());

	it("sets and clears provider reauthentication", () => {
		pendingStore.setReauth("s1", { provider: "openai" });
		expect(pendingStore.getSnapshot().reauth.s1?.provider).toBe("openai");
		pendingStore.clearReauth("s1");
		expect(pendingStore.getSnapshot().reauth.s1).toBeUndefined();
	});

	it("clearing an unset session is a no-op", () => {
		pendingStore.clearReauth("missing");
		expect(pendingStore.getSnapshot().reauth).toEqual({});
	});
});

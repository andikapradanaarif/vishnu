import { describe, expect, test } from "bun:test";

import { ApiClient } from "../client";
import { AgentClient } from "./sdk";

describe("AgentClient shell commands", () => {
	test("marks a session-initiating command so crush can title the session", async () => {
		const calls: Array<{ url: string; body?: unknown }> = [];
		const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
			calls.push({
				url: String(input),
				body: init?.body ? JSON.parse(String(init.body)) : undefined,
			});
			return new Response(JSON.stringify({ output: "ok", exit_code: 0 }), {
				status: 200,
				headers: { "Content-Type": "application/json" },
			});
		}) as unknown as typeof fetch;

		const api = new ApiClient({ baseUrl: "/p/p1/v1", fetch: fakeFetch });
		const output = await new AgentClient(api).runShell("w1", "s1", "git status", true);

		expect(output.exit_code).toBe(0);
		expect(calls[0]?.url).toBe("/p/p1/v1/workspaces/w1/agent/sessions/s1/shell");
		expect(calls[0]?.body).toEqual({
			session_id: "s1",
			command: "git status",
			is_first_message: true,
		});
	});
});

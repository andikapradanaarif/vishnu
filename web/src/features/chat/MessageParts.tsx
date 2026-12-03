import { useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import type {
	ContentPart,
	Message,
	SubAgentReport,
	Todo,
	ToolCall,
	ToolResult,
} from "@vishnu/api-contract";
import { clamp, prettyJson } from "@/utils/format";
import { usePendingState } from "@/services/pendingStore";
import { Markdown } from "./Markdown";
import { TodoList } from "./TodoList";

/** The todos tool's input is a JSON string of `{todos: [...]}` — parse
 *  it so the call renders as a checklist instead of a raw blob. */
function parsePlan(input: string): Todo[] | null {
	try {
		const parsed = JSON.parse(input) as { todos?: Todo[] };
		return Array.isArray(parsed?.todos) ? parsed.todos : null;
	} catch {
		return null;
	}
}

/** Elapsed time between a tool call's start and its result's finish. */
function elapsedMs(call: ToolCall, results?: ReadonlyMap<string, ToolResult>): number | null {
	if (!call.started_at_ms) return null;
	const end = results?.get(call.id)?.finished_at_ms;
	if (!end || end < call.started_at_ms) return null;
	return end - call.started_at_ms;
}

function formatElapsed(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
	const m = Math.floor(ms / 60_000);
	return `${m}m ${Math.round((ms - m * 60_000) / 1000)}s`;
}

function MessageDetails({
	label,
	initiallyOpen,
	children,
}: {
	label: string;
	initiallyOpen?: boolean;
	children: () => ReactNode;
}) {
	const [expanded, setExpanded] = useState(!!initiallyOpen);
	return (
		<details
			className="group mt-1.5"
			open={initiallyOpen}
			onToggle={(event) => setExpanded(event.currentTarget.open)}
		>
			<summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs text-ghost hover:text-on-surface-muted select-none [&::-webkit-details-marker]:hidden">
				<Icon
					icon="ri:arrow-right-s-line"
					width={14}
					className="shrink-0 transition-transform group-open:rotate-90"
				/>
				{label}
			</summary>
			{expanded && children()}
		</details>
	);
}

/**
 * Live shell/job output streaming in while the tool call runs
 * (tool_progress SSE, v0.104+). Rendered inside the call's card; the
 * finished tool result replaces it with the complete output.
 */
function LiveToolOutput({ toolCallId }: { toolCallId: string }) {
	const { toolProgress } = usePendingState();
	const live = toolProgress[toolCallId];
	if (!live?.output.trim()) return null;
	return (
		<pre className="mt-1.5 max-h-60 overflow-auto border border-border bg-cabinet p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-on-surface-muted">
			{clamp(live.output, 4000)}
		</pre>
	);
}

/** Renders one content part of a message in reading order. */
export function MessagePart({
	part,
	role,
	results,
}: {
	part: ContentPart;
	role: Message["role"];
	/** tool_call_id → result, for elapsed time on calls (v0.101+ fields). */
	results?: ReadonlyMap<string, ToolResult>;
}) {
	switch (part.type) {
		case "text": {
			const { text, hidden } = part.data as { text: string; hidden?: boolean };
			if (hidden || !text.trim()) return null;
			return role === "assistant" ? (
				<Markdown>{text}</Markdown>
			) : (
				<p className="text-[15px] leading-relaxed whitespace-pre-wrap break-words text-on-surface">
					{text}
				</p>
			);
		}
		case "reasoning": {
			const { thinking } = part.data as { thinking: string };
			if (!thinking?.trim()) return null;
			return (
				<details className="group border border-border border-l-2 border-l-primary-500/70 bg-surface px-3 py-2 text-xs text-on-surface-muted">
					<summary className="flex cursor-pointer list-none items-center gap-1.5 select-none [&::-webkit-details-marker]:hidden">
						<Icon
							icon="ri:arrow-right-s-line"
							width={15}
							className="shrink-0 text-primary-400 transition-transform group-open:rotate-90"
						/>
						<span className="eyebrow text-primary-400">Thinking</span>
					</summary>
					<p className="mt-2 border-t border-border pt-2 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words text-on-surface-muted">
						{thinking}
					</p>
				</details>
			);
		}
		case "tool_call": {
			const call = part.data as ToolCall;
			const plan = call.name === "todos" ? parsePlan(call.input) : null;
			const elapsed = elapsedMs(call, results);
			return (
				<div className="border border-border border-l-2 border-l-info-500/70 bg-surface px-3 py-2">
					<div className="flex items-center gap-2 text-xs">
						<Icon icon="ri:tools-line" width={14} className="shrink-0 text-info-400" />
						<span className="min-w-0 truncate font-mono font-medium text-info-300">
							{call.name}
						</span>
						{!call.finished && (
							<span className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px] text-warning-300">
								<span className="blink inline-block size-1.5 bg-warning-400" />
								running
							</span>
						)}
						{call.finished && elapsed !== null && (
							<span className="ml-auto shrink-0 text-[11px] text-ghost tabular-nums">
								{formatElapsed(elapsed)}
							</span>
						)}
					</div>
					{plan && (
						<div className="mt-2 border-t border-border pt-2">
							<TodoList todos={plan} />
						</div>
					)}
					{!plan && call.input && (
						<MessageDetails label="View input">
							{() => (
								<pre className="mt-1.5 max-h-60 overflow-auto border border-border bg-cabinet p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-on-surface-muted">
									{clamp(prettyJson(call.input), 4000)}
								</pre>
							)}
						</MessageDetails>
					)}
					{!call.finished && <LiveToolOutput toolCallId={call.id} />}
				</div>
			);
		}
		case "tool_result": {
			const res = part.data as ToolResult;
			if (!res.content?.trim()) return null;
			return (
				<details
					className={`group border border-l-2 px-3 py-2 ${
						res.is_error
							? "border-danger-500/50 border-l-danger-500 bg-danger-950/30"
							: "border-border border-l-border-strong bg-surface"
					}`}
				>
					<summary className="flex cursor-pointer list-none items-center gap-1.5 text-xs select-none [&::-webkit-details-marker]:hidden">
						<Icon
							icon="ri:arrow-right-s-line"
							width={15}
							className={`shrink-0 transition-transform group-open:rotate-90 ${
								res.is_error ? "text-danger-400" : "text-ghost"
							}`}
						/>
						<Icon
							icon={res.is_error ? "ri:error-warning-line" : "ri:check-line"}
							width={14}
							className={`shrink-0 ${res.is_error ? "text-danger-400" : "text-success-400"}`}
						/>
						<span className={res.is_error ? "text-danger-300" : "text-on-surface-muted"}>
							<span className="font-mono">{res.name || "tool"}</span> output
							{res.is_error ? " · error" : ""}
						</span>
					</summary>
					<pre className="mt-2 max-h-64 overflow-auto border border-border bg-cabinet p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-on-surface-muted">
						{clamp(res.content, 6000)}
					</pre>
				</details>
			);
		}
		case "sub_agent_report": {
			const report = part.data as SubAgentReport;
			return (
				<div
					className={`border border-l-2 px-3 py-2 ${
						report.failed
							? "border-danger-500/50 border-l-danger-500 bg-danger-950/30"
							: "border-primary-300 border-l-primary-400 bg-primary-50/80"
					}`}
				>
					<div className="flex items-center gap-2 text-xs">
						<Icon
							icon="ri:robot-2-line"
							width={14}
							className={`shrink-0 ${report.failed ? "text-danger-400" : "text-primary-400"}`}
						/>
						<span className="font-display text-base leading-none text-primary-400">
							{report.label || "Sub-agent"}
						</span>
						{report.model && (
							<span className="truncate font-mono text-[11px] text-ghost">{report.model}</span>
						)}
						{report.failed && (
							<span className="ml-auto shrink-0 border border-danger-500/50 bg-danger-950/60 px-1.5 py-0.5 text-[11px] text-danger-300">
								failed
							</span>
						)}
					</div>
					{report.output.trim() && (
						<MessageDetails label="View report" initiallyOpen={report.failed}>
							{() => (
								<div className="mt-2 border-t border-border pt-2">
									<Markdown>{report.output}</Markdown>
								</div>
							)}
						</MessageDetails>
					)}
				</div>
			);
		}
		case "shell_command": {
			const sh = part.data as { command: string; output: string };
			return (
				<div className="border border-border border-l-2 border-l-success-500 bg-cabinet px-3 py-2 font-mono text-xs">
					<div className="break-all text-success-400">$ {sh.command}</div>
					{sh.output && (
						<pre className="mt-1.5 max-h-64 overflow-auto leading-relaxed whitespace-pre-wrap break-words text-on-surface-muted">
							{clamp(sh.output, 4000)}
						</pre>
					)}
				</div>
			);
		}
		default:
			return null;
	}
}

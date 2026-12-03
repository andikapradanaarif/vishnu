import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "@vishnu/ui-component/button";
import { Icon } from "@iconify/react";
import { useLspDiagnosticSummary, useMessages, useRunningJobs, useSessions } from "@/hooks/queries";
import { pendingStore, usePendingState } from "@/services/pendingStore";
import { LoadingSpinner } from "@vishnu/ui-component/loadingAnimation";
import { errorLabel } from "@/utils/errors";
import { descendantsOf } from "@/utils/sessions";
import type { Message, ToolResult } from "@vishnu/api-contract";
import { MessagePart } from "./MessageParts";
import { TodoList } from "./TodoList";
import { PermissionCard } from "@/features/prompts/PermissionCard";
import { QuestionCard } from "@/features/prompts/QuestionCard";

interface ChatPaneProps {
	wid: string;
	sid: string;
}

const EMPTY_MESSAGES: Message[] = [];

export function ChatPane({ wid, sid }: ChatPaneProps) {
	const {
		data: messages = EMPTY_MESSAGES,
		isLoading,
		error,
		refetch,
		isRefetching,
	} = useMessages(wid, sid);
	const { data: sessions } = useSessions(wid);
	const { data: runningJobs } = useRunningJobs(wid, sid);
	const { data: diagnostics } = useLspDiagnosticSummary(wid);
	const { busy, permissions, questions, conn, reauth: reauthBySid } = usePendingState();
	const scrollRef = useRef<HTMLDivElement>(null);
	// The status and activity rows use the same measurements as messages.
	const activityIndex = messages.length + 1;
	const [atEnd, setAtEnd] = useState(true);
	const previousMessageCount = useRef<number>(undefined);
	const virtualizer = useVirtualizer({
		count: activityIndex + 1,
		gap: 16,
		getScrollElement: () => scrollRef.current,
		getItemKey: useCallback(
			(index: number) => {
				if (index === 0) return "status";
				if (index === activityIndex) return "activity";
				return `message-${messages[index - 1].id}`;
			},
			[messages, activityIndex],
		),
		estimateSize: (index) => (index === 0 || index === activityIndex ? 16 : 120),
		anchorTo: "end",
		scrollEndThreshold: 80,
		overscan: 5,
		directDomUpdates: true,
		directDomUpdatesMode: "position",
		rangeExtractor: useCallback(
			(range: Parameters<typeof defaultRangeExtractor>[0]) => {
				const indexes = defaultRangeExtractor(range);
				// Keep pending question drafts alive while the reader scrolls.
				if (indexes.at(-1) !== activityIndex) indexes.push(activityIndex);
				return indexes;
			},
			[activityIndex],
		),
		onChange: (instance) => setAtEnd(instance.isAtEnd()),
	});
	useLayoutEffect(() => {
		if (previousMessageCount.current === messages.length) return;
		previousMessageCount.current = messages.length;
		// The activity row keeps its key as messages are inserted before it.
		if (atEnd) virtualizer.scrollToEnd();
	}, [atEnd, messages.length, virtualizer]);

	// Prompts from this session's sub-agent sessions land here too —
	// crush delivers them to the parent's viewers under the child's id.
	const covered = descendantsOf(sessions ?? [], sid);
	const sessionPermissions = permissions.filter((p) => covered.has(p.session_id));
	const sessionQuestions = questions.filter((q) => covered.has(q.session_id));
	const reauth = reauthBySid[sid];
	const todos = sessions?.find((s) => s.id === sid)?.todos;
	const doneCount = todos?.filter((t) => t.status === "completed").length ?? 0;
	const hasIncompleteTodos = todos?.some((t) => t.status !== "completed") ?? false;

	const status = (
		<div className="flex flex-col gap-3 pt-4">
			{isLoading && (
				<div className="flex items-center justify-center gap-3 py-10 text-center font-display text-lg text-on-surface-muted">
					<LoadingSpinner size={16} className="text-primary-400" /> loading transcript…
				</div>
			)}
			{error && (
				<div className="flex flex-col items-center gap-2 py-4 text-center">
					<p className="font-display text-sm text-danger-400">{errorLabel(error)}</p>
					<Button
						size="sm"
						variant="outlined"
						className="font-display"
						isLoading={isRefetching}
						onClick={() => refetch()}
					>
						RETRY
					</Button>
				</div>
			)}
			{!isLoading && !error && messages.length === 0 && (
				<div className="flex flex-col items-center gap-3 py-20 text-center">
					<span className="glow font-display text-4xl text-primary-400">
						READY<span className="blink">_</span>
					</span>
					<p className="max-w-sm text-sm leading-relaxed text-on-surface-muted">
						Describe what you want the agent to do. Type <span className="kbd">/</span> for commands
						like <span className="text-primary-400">/init</span> or{" "}
						<span className="text-primary-400">/shell</span>.
					</p>
				</div>
			)}

			{reauth && (
				<div className="flex items-center gap-3 border-2 border-danger-500/60 bg-danger-950/40 px-3 py-2 text-xs leading-relaxed text-danger-200">
					<Icon icon="ri:key-2-line" width={16} className="shrink-0 text-danger-400" />
					<span className="min-w-0 flex-1">
						provider <span className="font-mono">{reauth.provider}</span> needs reauthentication —
						sign in on the agent host
						{reauth.url && (
							<>
								{" "}
								or open{" "}
								<a
									href={reauth.url}
									target="_blank"
									rel="noreferrer"
									className="text-info-300 underline"
								>
									the verification page
								</a>
							</>
						)}
						.
					</span>
					<button
						type="button"
						onClick={() => pendingStore.clearReauth(sid)}
						className="shrink-0 px-1 font-display text-base text-danger-400 hover:text-danger-300"
					>
						Dismiss
					</button>
				</div>
			)}

			{conn !== "open" && (
				<div className="flex items-center justify-center gap-2 border border-dashed border-warning-500/50 bg-warning-950/30 px-3 py-1.5 text-xs text-warning-300">
					<LoadingSpinner size={12} className="text-warning-400" />
					{conn === "closed"
						? "event stream closed — reconnecting…"
						: "reconnecting to event stream…"}
				</div>
			)}
		</div>
	);

	const activity = (
		<div className="flex flex-col gap-3 pb-4">
			{todos && hasIncompleteTodos && (
				<details className="group border-2 border-border bg-surface" open={busy[sid]}>
					<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 select-none [&::-webkit-details-marker]:hidden">
						<Icon
							icon="ri:arrow-right-s-line"
							width={16}
							className="shrink-0 text-ghost transition-transform group-open:rotate-90"
						/>
						<span className="eyebrow text-on-surface-muted">Plan</span>
						<span className="ml-auto text-xs text-ghost tabular-nums">
							{doneCount}/{todos.length} done
						</span>
						<span className="h-1.5 w-16 bg-raised">
							<span
								className="block h-full bg-primary-500"
								style={{ width: `${(doneCount / todos.length) * 100}%` }}
							/>
						</span>
					</summary>
					<div className="border-t border-border px-3 py-2.5">
						<TodoList todos={todos} stale={!busy[sid]} />
					</div>
				</details>
			)}

			{(runningJobs ?? 0) > 0 && (
				<div className="flex items-center gap-2 text-xs text-info-300">
					<Icon icon="ri:terminal-box-line" width={14} className="shrink-0 text-info-400" />
					{runningJobs} background {runningJobs === 1 ? "job" : "jobs"} running
				</div>
			)}

			{diagnostics && (diagnostics.error > 0 || diagnostics.warning > 0) && (
				<div className="flex items-center gap-3 text-xs">
					<span className="flex items-center gap-1.5 text-ghost">
						<Icon icon="ri:code-s-slash-line" width={14} className="shrink-0" />
						workspace
					</span>
					{diagnostics.error > 0 && (
						<span className="flex items-center gap-1 text-danger-300">
							<Icon icon="ri:close-circle-line" width={13} className="shrink-0" />
							{diagnostics.error} {diagnostics.error === 1 ? "error" : "errors"}
						</span>
					)}
					{diagnostics.warning > 0 && (
						<span className="flex items-center gap-1 text-warning-300">
							<Icon icon="ri:error-warning-line" width={13} className="shrink-0" />
							{diagnostics.warning} {diagnostics.warning === 1 ? "warning" : "warnings"}
						</span>
					)}
				</div>
			)}

			{busy[sid] && (
				<div className="flex items-center gap-2 text-sm text-on-surface-muted">
					<LoadingSpinner size={14} className="text-primary-400" />
					Agent is working<span className="blink">…</span>
				</div>
			)}

			{sessionPermissions.map((request) => (
				<PermissionCard key={request.id} wid={wid} request={request} />
			))}
			{sessionQuestions.map((request) => (
				<QuestionCard key={request.id} wid={wid} request={request} />
			))}
		</div>
	);

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<div
				ref={scrollRef}
				data-scroll-restoration-id={`transcript-${wid}-${sid}`}
				className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto [overflow-anchor:none]"
			>
				<div ref={virtualizer.containerRef} className="relative mx-auto max-w-3xl">
					{virtualizer.getVirtualItems().map(({ key, index }) => (
						<div
							key={key}
							ref={virtualizer.measureElement}
							data-index={index}
							className="absolute inset-x-0 flex flex-col px-3 sm:px-6"
						>
							{index === 0 ? (
								status
							) : index === activityIndex ? (
								activity
							) : (
								<MessageView message={messages[index - 1]} />
							)}
						</div>
					))}
				</div>
			</div>
			{!atEnd && (
				<button
					type="button"
					className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 border-2 border-border-strong bg-surface px-3 py-1 text-xs text-on-surface-muted shadow-[4px_4px_0_rgba(0,0,0,0.45)] hover:border-primary-500 hover:text-primary-400"
					onClick={() => virtualizer.scrollToEnd()}
				>
					<Icon icon="ri:arrow-down-line" width={14} />
					Jump to latest
				</button>
			)}
		</div>
	);
}

const MessageView = memo(function MessageView({ message }: { message: Message }) {
	// tool_call parts carry started_at_ms; pairing them with their
	// result's finished_at_ms yields the elapsed time on the call header.
	const results = new Map<string, ToolResult>();
	for (const p of message.parts) {
		if (p.type === "tool_result") {
			const r = p.data as ToolResult;
			results.set(r.tool_call_id, r);
		}
	}

	if (message.role === "user") {
		return (
			<div className="max-w-[85%] self-end border border-pink-500/40 border-r-4 border-r-pink-500 bg-pink-500/10 px-4 py-2.5">
				{message.parts.map((p, i) => (
					<MessagePart key={i} part={p} role={message.role} results={results} />
				))}
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-2.5">
			{message.parts.map((p, i) => (
				<MessagePart key={i} part={p} role={message.role} results={results} />
			))}
		</div>
	);
});

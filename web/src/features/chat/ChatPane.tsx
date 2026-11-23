import { memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { Button } from "@vishnu/ui-component/button";
import { EmptyState } from "@vishnu/ui-component/emptyState";
import { useMessages, useSessions } from "@/hooks/queries";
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
	const { busy, permissions, questions, conn, reauth: reauthBySid } = usePendingState();
	const scrollRef = useRef<HTMLDivElement>(null);
	// The status and activity rows use the same measurements as messages.
	const activityIndex = messages.length + 1;
	const [atEnd, setAtEnd] = useState(true);
	const previousMessageCount = useRef<number>(undefined);
	const virtualizer = useVirtualizer({
		count: activityIndex + 1,
		gap: 12,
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
			{!isLoading && messages.length === 0 && (
				<EmptyState
					text="No messages yet — send a prompt to start"
					className="py-16 font-display text-lg"
				/>
			)}

			{reauth && (
				<div className="flex items-center gap-2 border border-danger-500/60 bg-danger-950/30 px-3 py-1.5 font-display text-xs text-danger-300">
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
						className="shrink-0 cursor-pointer font-display text-danger-400 hover:text-danger-300"
					>
						DISMISS
					</button>
				</div>
			)}

			{conn !== "open" && (
				<div className="flex items-center justify-center gap-2 border border-dashed border-warning-500/50 bg-warning-950/20 px-3 py-1.5 font-display text-xs text-warning-400">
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
			{todos && todos.length > 0 && (
				<details className="border border-border bg-raised" open={busy[sid]}>
					<summary className="cursor-pointer px-3 py-2 font-display text-sm tracking-[0.15em] text-on-surface-muted select-none">
						PLAN {doneCount}/{todos.length}
					</summary>
					<div className="border-t border-border px-3 py-2">
						<TodoList todos={todos} stale={!busy[sid]} />
					</div>
				</details>
			)}

			{busy[sid] && (
				<div className="flex items-center gap-2 font-display text-sm text-on-surface-muted">
					<LoadingSpinner size={14} className="text-primary-400" />
					agent is working…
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
				<Button
					size="sm"
					variant="outlined"
					className="absolute right-4 bottom-3 z-10 bg-surface"
					onClick={() => virtualizer.scrollToEnd()}
				>
					Latest
				</Button>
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
			<div className="self-end max-w-[85%] border-2 border-pink-500/60 bg-pink-500/10 px-3.5 py-2">
				{message.parts.map((p, i) => (
					<MessagePart key={i} part={p} role={message.role} results={results} />
				))}
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-1.5">
			{message.parts.map((p, i) => (
				<MessagePart key={i} part={p} role={message.role} results={results} />
			))}
		</div>
	);
});

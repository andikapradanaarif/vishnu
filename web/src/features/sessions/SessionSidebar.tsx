import { useState, type ReactNode } from "react";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import { Dialog } from "@vishnu/ui-component/dialog";
import { usePendingState } from "@/services/pendingStore";
import { clientId } from "@/services/clientId";
import { LoadingSpinner } from "@vishnu/ui-component/loadingAnimation";
import { useCreateSession, useDeleteSession, useSessions } from "@/hooks/queries";
import { formatCost, sessionTime } from "@/utils/format";
import type { Session } from "@vishnu/api-contract";

interface SessionSidebarProps {
	wid: string;
	activeId: string | undefined;
	onSelect: (id: string) => void;
	/** Sits above the new-session button — the project switcher. */
	header?: ReactNode;
	/** Pinned below the list — account row. */
	footer?: ReactNode;
}

const DAY = 24 * 60 * 60 * 1000;

/** Buckets sessions by last activity so long lists scan by recency. */
function groupLabel(epochSeconds: number, now: number): string {
	const startOfToday = new Date(now);
	startOfToday.setHours(0, 0, 0, 0);
	const t = epochSeconds * 1000;
	if (t >= startOfToday.getTime()) return "Today";
	if (t >= startOfToday.getTime() - DAY) return "Yesterday";
	if (t >= startOfToday.getTime() - 6 * DAY) return "This week";
	return "Older";
}

export function SessionSidebar({ wid, activeId, onSelect, header, footer }: SessionSidebarProps) {
	const { data: sessions, isLoading, error } = useSessions(wid);
	const createSession = useCreateSession(wid);
	const deleteSession = useDeleteSession(wid);
	const { busy, clientSessions } = usePendingState();
	// Sessions another tab/client of this workspace is viewing right now
	// (client_session SSE). Own tab excluded — the active highlight
	// already covers it.
	const viewedElsewhere = new Set(
		Object.entries(clientSessions)
			.filter(([id, sid]) => id !== clientId() && sid)
			.map(([, sid]) => sid),
	);
	const [deletingId, setDeletingId] = useState<string | null>(null);
	const deleting = sessions?.find((s) => s.id === deletingId);

	const sorted = [...(sessions ?? [])].sort((a, b) => b.updated_at - a.updated_at);
	const now = Date.now();
	const groups: { label: string; items: Session[] }[] = [];
	for (const s of sorted) {
		const label = groupLabel(s.updated_at, now);
		const last = groups.at(-1);
		if (last?.label === label) last.items.push(s);
		else groups.push({ label, items: [s] });
	}

	return (
		<div className="flex h-full min-h-0 flex-col">
			{header}

			<div className="px-3 pt-3 pb-1">
				<Button
					size="md"
					className="w-full justify-center font-display text-lg tracking-[0.08em]"
					icon={<Icon icon="ri:add-line" width={18} />}
					isLoading={createSession.isPending}
					onClick={() => createSession.mutate(undefined, { onSuccess: (s) => onSelect(s.id) })}
				>
					New session
				</Button>
			</div>

			<nav aria-label="Sessions" className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
				{isLoading && (
					<div className="flex items-center justify-center gap-2 py-8 text-sm text-on-surface-muted">
						<LoadingSpinner size={14} className="text-primary-400" /> Loading sessions…
					</div>
				)}
				{error && <p className="px-2 py-4 text-xs text-danger-400">{error.message}</p>}
				{!isLoading && !error && sorted.length === 0 && (
					<p className="px-3 py-8 text-center text-sm text-ghost">
						No sessions yet. Start one above.
					</p>
				)}

				{groups.map((group) => (
					<section key={group.label}>
						<h2 className="eyebrow px-2 pt-4 pb-1.5">{group.label}</h2>
						<ul className="flex flex-col gap-0.5">
							{group.items.map((s) => (
								<li key={s.id}>
									<SessionRow
										session={s}
										active={s.id === activeId}
										busy={busy[s.id] ?? s.is_busy}
										viewedElsewhere={viewedElsewhere.has(s.id)}
										onSelect={() => onSelect(s.id)}
										onDelete={() => setDeletingId(s.id)}
									/>
								</li>
							))}
						</ul>
					</section>
				))}
			</nav>

			{footer}

			<Dialog
				isOpen={deletingId !== null}
				onClose={() => setDeletingId(null)}
				title="Delete session?"
				titleClassName="font-display text-2xl"
				containerClassName="mx-3 w-full max-w-sm"
				className="w-full pixel-border bg-surface"
			>
				<p className="text-sm leading-relaxed text-on-surface-muted">
					<span className="text-on-surface">“{deleting?.title || "New session"}”</span> and its
					messages and plan will be removed permanently.
				</p>
				<div className="mt-5 flex justify-end gap-2">
					<Button
						variant="text"
						size="md"
						className="font-display text-lg"
						onClick={() => setDeletingId(null)}
					>
						Cancel
					</Button>
					<Button
						color="danger"
						size="md"
						className="font-display text-lg"
						icon={<Icon icon="ri:delete-bin-line" width={16} />}
						isLoading={deleteSession.isPending}
						onClick={() =>
							deletingId &&
							deleteSession.mutate(deletingId, { onSuccess: () => setDeletingId(null) })
						}
					>
						Delete
					</Button>
				</div>
			</Dialog>
		</div>
	);
}

interface SessionRowProps {
	/** Another client of this workspace is viewing the session. */
	viewedElsewhere?: boolean;
	session: Session;
	active: boolean;
	busy: boolean;
	onSelect: () => void;
	onDelete: () => void;
}

function SessionRow({
	session,
	active,
	busy,
	viewedElsewhere,
	onSelect,
	onDelete,
}: SessionRowProps) {
	const meta = [
		session.message_count > 0 ? `${session.message_count} msgs` : null,
		session.cost > 0 ? formatCost(session.cost) : null,
	].filter(Boolean);

	return (
		<div
			className={`group relative flex items-stretch border-l-2 transition-colors ${
				active
					? "border-primary-400 bg-primary-500/12"
					: "border-transparent hover:border-border-strong hover:bg-raised"
			}`}
		>
			<button
				type="button"
				onClick={onSelect}
				aria-current={active ? "page" : undefined}
				className="min-w-0 flex-1 px-2.5 py-2 text-left"
			>
				<span className="flex items-center gap-2">
					<StatusDot busy={busy} attached={session.attached_clients} />
					<span
						className={`min-w-0 flex-1 truncate text-sm ${
							active ? "text-on-surface" : "text-ink-2 group-hover:text-on-surface"
						}`}
					>
						{session.title || "New session"}
					</span>
					{viewedElsewhere && (
						<Icon
							icon="ri:eye-line"
							width={13}
							className="shrink-0 text-info-400"
							aria-label="Viewed in another tab"
						/>
					)}
				</span>
				<span className="mt-1 flex items-center gap-2 pl-4 text-[11px] text-ghost">
					<span className="min-w-0 flex-1 truncate">
						{busy ? (
							<span className="text-success-400">working…</span>
						) : (
							meta.join(" · ") || "empty"
						)}
					</span>
					<span
						className="shrink-0 tabular-nums"
						title={new Date(session.updated_at * 1000).toLocaleString()}
					>
						{sessionTime(session.updated_at)}
					</span>
				</span>
			</button>
			<button
				type="button"
				onClick={onDelete}
				title="Delete session"
				aria-label={`Delete ${session.title || "session"}`}
				className="flex w-8 shrink-0 items-center justify-center text-ghost transition-opacity hover:text-danger-400 focus-visible:opacity-100 md:opacity-0 md:group-hover:opacity-100"
			>
				<Icon icon="ri:delete-bin-line" width={15} />
			</button>
		</div>
	);
}

function StatusDot({ busy, attached }: { busy: boolean; attached: number }) {
	if (busy) {
		return (
			<span className="flex size-2 shrink-0 items-center justify-center" title="Agent is working">
				<LoadingSpinner size={10} className="text-success-400" />
			</span>
		);
	}
	if (attached > 0) {
		return (
			<span
				className="size-2 shrink-0 bg-success-400"
				title={`${attached} ${attached === 1 ? "client" : "clients"} attached`}
			/>
		);
	}
	return <span className="size-2 shrink-0 border border-border-strong" title="Idle" />;
}

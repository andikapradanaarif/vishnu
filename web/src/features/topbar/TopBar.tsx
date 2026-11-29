import type { Project } from "@vishnu/api-contract";
import { LoadingSpinner } from "@vishnu/ui-component/loadingAnimation";
import { useSessions } from "@/hooks/queries";
import { usePendingState } from "@/services/pendingStore";
import { formatCost } from "@/utils/format";
import { IconButton } from "@/features/shell/IconButton";

interface TopBarProps {
	project: Project;
	workspaceId: string;
	/** Active room — its title and run state headline the bar. */
	sessionId?: string;
	menuOpen?: boolean;
	onMenu: () => void;
	onSettings: () => void;
}

/** Context bar over the transcript: where you are, what the agent is
    doing, and the settings entry point. */
export function TopBar({
	project,
	workspaceId,
	sessionId,
	menuOpen = false,
	onMenu,
	onSettings,
}: TopBarProps) {
	const { data: sessions } = useSessions(workspaceId);
	const { busy } = usePendingState();
	const session = sessionId ? sessions?.find((s) => s.id === sessionId) : undefined;
	const working = sessionId ? (busy[sessionId] ?? session?.is_busy ?? false) : false;
	const title = sessionId ? session?.title || "New session" : project.name;

	return (
		<header className="flex h-14 min-w-0 shrink-0 items-center gap-2 border-b-2 border-border bg-surface px-2 sm:px-4">
			<IconButton
				icon={menuOpen ? "ri:close-line" : "ri:menu-line"}
				label={menuOpen ? "Close menu" : "Open menu"}
				size={20}
				onClick={onMenu}
				className="md:hidden"
			/>

			<div className="min-w-0 flex-1">
				{/* The sidebar names the project on md+; small screens need it here. */}
				<div className="truncate text-[11px] leading-tight text-ghost md:hidden">
					{project.name}
				</div>
				<div className="flex min-w-0 items-center gap-2.5">
					<h1 className="truncate font-display text-lg leading-tight text-on-surface md:text-xl">
						{title}
					</h1>
					{working && (
						<span className="flex shrink-0 items-center gap-1.5 border border-success-500/40 bg-success-950/40 px-1.5 py-0.5 text-[11px] text-success-300">
							<LoadingSpinner size={10} className="text-success-400" />
							working
						</span>
					)}
				</div>
			</div>

			{session && (session.message_count > 0 || session.cost > 0) && (
				<div className="hidden shrink-0 items-center gap-3 text-xs text-ghost tabular-nums sm:flex">
					{session.message_count > 0 && <span>{session.message_count} msgs</span>}
					{session.cost > 0 && (
						<span className="border-l border-border pl-3">{formatCost(session.cost)}</span>
					)}
				</div>
			)}

			<IconButton icon="ri:settings-3-line" label="Settings" size={20} onClick={onSettings} />
		</header>
	);
}

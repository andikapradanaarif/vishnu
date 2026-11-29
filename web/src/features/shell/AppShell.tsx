import { useEffect, useState } from "react";
import { Outlet, useNavigate, useParams } from "@tanstack/react-router";
import { Drawer } from "@vishnu/ui-component/drawer";
import { useCrushEvents } from "@/hooks/useCrushEvents";
import { useLogout, useMe, useProjects, useSessions } from "@/hooks/queries";
import { resetCrushState } from "@/services/crushState";
import { TopBar } from "@/features/topbar/TopBar";
import { ProjectSwitcher } from "@/features/topbar/ProjectSwitcher";
import { SettingsDialog } from "@/features/settings/SettingsDialog";
import { SessionSidebar } from "@/features/sessions/SessionSidebar";
import { IconButton } from "./IconButton";
import type { Project } from "@vishnu/api-contract";

interface AppShellProps {
	project: Project;
	wid: string;
}

/** Session layout: sidebar (project, sessions, account), topbar and routed content. */
export function AppShell({ project, wid }: AppShellProps) {
	const { data: sessions, isFetching } = useSessions(wid);
	const { data: projects } = useProjects();
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [settingsOpen, setSettingsOpen] = useState(false);
	const navigate = useNavigate();
	const logout = useLogout();
	const params = useParams({ strict: false }) as { sessionId?: string };
	const activeSessionId = params.sessionId;
	// The route loader's copy is a snapshot; the registry query is what
	// the settings dialog writes to, so prefer the fresher one.
	const current = projects?.find((p) => p.id === project.id) ?? project;

	useCrushEvents(wid, activeSessionId);

	// If the URL points at a deleted session, fall back to the project home.
	useEffect(() => {
		if (isFetching) return;
		if (activeSessionId && sessions && !sessions.some((s) => s.id === activeSessionId)) {
			navigate({
				to: "/projects/$projectId",
				params: { projectId: project.id },
				replace: true,
			});
		}
	}, [activeSessionId, sessions, isFetching, navigate, project.id]);

	const selectSession = (id: string) => {
		setDrawerOpen(false);
		navigate({
			to: "/projects/$projectId/sessions/$sessionId",
			params: { projectId: project.id, sessionId: id },
		});
	};

	const switchProject = () => {
		setDrawerOpen(false);
		resetCrushState();
		navigate({ to: "/projects" });
	};

	const selectProject = (id: string) => {
		setDrawerOpen(false);
		if (id === project.id) return;
		resetCrushState();
		navigate({ to: "/projects/$projectId", params: { projectId: id } });
	};

	const signOut = () => {
		setDrawerOpen(false);
		resetCrushState();
		logout.mutate(undefined, {
			onSuccess: () => navigate({ to: "/login", replace: true }),
		});
	};

	const switcher = (
		<div className="px-3 pt-3">
			<ProjectSwitcher project={project} onBack={switchProject} onSelectProject={selectProject} />
		</div>
	);
	const footer = <AccountFooter onSignOut={signOut} signingOut={logout.isPending} />;

	return (
		<div className="flex h-dvh overflow-x-hidden bg-cabinet text-on-surface">
			{/* Desktop sidebar */}
			<aside className="hidden w-72 shrink-0 flex-col border-r-2 border-border bg-surface md:flex">
				<div className="flex h-14 shrink-0 items-center border-b-2 border-border px-4">
					<button
						type="button"
						onClick={switchProject}
						title="All projects"
						className="glow font-logo text-[11px] tracking-[0.25em] text-primary-400 hover:text-primary-300"
					>
						VISHNU
					</button>
				</div>
				<div className="min-h-0 flex-1">
					<SessionSidebar
						wid={wid}
						activeId={activeSessionId}
						onSelect={selectSession}
						header={switcher}
						footer={footer}
					/>
				</div>
			</aside>

			{/* Mobile sessions drawer */}
			<Drawer
				isOpen={drawerOpen}
				onClose={() => setDrawerOpen(false)}
				position="left"
				width="w-80"
				name="menu-drawer"
				title="VISHNU"
				className="border-r-2 border-border bg-surface md:hidden [&>div:first-child]:border-border [&>div:first-child]:py-3 [&>div:first-child_h3]:font-logo [&>div:first-child_h3]:text-[11px] [&>div:first-child_h3]:tracking-[0.25em] [&>div:first-child_h3]:text-primary-400 [&>div:last-child]:p-0"
			>
				<SessionSidebar
					wid={wid}
					activeId={activeSessionId}
					onSelect={selectSession}
					header={switcher}
					footer={footer}
				/>
			</Drawer>

			<main className="flex min-w-0 flex-1 flex-col overflow-x-hidden">
				<TopBar
					project={project}
					workspaceId={wid}
					sessionId={activeSessionId}
					menuOpen={drawerOpen}
					onMenu={() => setDrawerOpen((open) => !open)}
					onSettings={() => setSettingsOpen(true)}
				/>
				<Outlet />
			</main>

			{settingsOpen && (
				<SettingsDialog
					pid={current.id}
					wid={wid}
					sid={activeSessionId}
					workspaceSkip={current.permission_skip}
					isOpen
					onClose={() => setSettingsOpen(false)}
				/>
			)}
		</div>
	);
}

/** Who is signed in, plus the way out — pinned to the sidebar bottom. */
function AccountFooter({ onSignOut, signingOut }: { onSignOut: () => void; signingOut: boolean }) {
	const { data: me } = useMe();
	const name = me?.name || me?.email || "Signed in";
	return (
		<div className="flex shrink-0 items-center gap-2.5 border-t-2 border-border px-3 py-2.5">
			<span className="flex size-8 shrink-0 items-center justify-center border border-primary-500/50 bg-primary-500/15 font-display text-lg text-primary-300">
				{name.slice(0, 1).toUpperCase()}
			</span>
			<div className="min-w-0 flex-1">
				<div className="truncate text-xs text-on-surface">{name}</div>
				{me?.name && <div className="truncate text-[11px] text-ghost">{me.email}</div>}
			</div>
			<IconButton
				icon="ri:logout-box-r-line"
				label="Log out"
				tone="danger"
				onClick={onSignOut}
				disabled={signingOut}
			/>
		</div>
	);
}

import { useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import { Chip } from "@vishnu/ui-component/chip";
import { Dialog } from "@vishnu/ui-component/dialog";
import { useDeleteProject, useMe, useProjects } from "@/hooks/queries";
import { LoadingSpinner } from "@vishnu/ui-component/loadingAnimation";
import { errorLabel } from "@/utils/errors";
import { IconButton } from "@/features/shell/IconButton";
import type { Project, ProjectMode } from "@vishnu/api-contract";
import { AddProjectDialog } from "./AddProjectDialog";

interface ProjectPickerProps {
	onSelect: (id: string) => void;
	onLogout: () => void;
}

const MODE_META: Record<ProjectMode, { label: string; className: string }> = {
	managed: {
		label: "LOCAL",
		className: "!rounded-sm border border-info-500/50 bg-info-500/10 text-info-300",
	},
	external: {
		label: "REMOTE",
		className: "!rounded-sm border border-pink-500/50 bg-pink-500/10 text-pink-300",
	},
};

function isSelectable(project: Project): boolean {
	return project.status !== "error";
}

function secondaryLine(project: Project): string | undefined {
	if (project.mode === "external") return project.upstream;
	return project.repo_url ?? project.path;
}

/** Main menu: the registered projects, with add and delete. */
export function ProjectPicker({ onSelect, onLogout }: ProjectPickerProps) {
	const { data: projects, isLoading, error, refetch, isFetching } = useProjects();
	const { data: me } = useMe();
	const deleteProject = useDeleteProject();
	const [addOpen, setAddOpen] = useState(false);
	const [pendingDelete, setPendingDelete] = useState<Project>();
	const [actionError, setActionError] = useState<string>();

	const confirmDelete = () => {
		if (!pendingDelete) return;
		setActionError(undefined);
		deleteProject.mutate(pendingDelete.id, {
			onSuccess: () => setPendingDelete(undefined),
			onError: (err) => setActionError(errorLabel(err)),
		});
	};

	const list = projects ?? [];

	return (
		<div className="flex min-h-dvh flex-col bg-cabinet text-on-surface">
			<header className="flex h-14 shrink-0 items-center justify-between border-b-2 border-border bg-surface px-4 sm:px-6">
				<span className="glow font-logo text-xs tracking-[0.25em] text-primary-400">VISHNU</span>
				<div className="flex min-w-0 items-center gap-2">
					{me?.email && (
						<span className="hidden max-w-56 truncate text-xs text-ghost sm:inline">
							{me.email}
						</span>
					)}
					<IconButton
						icon="ri:logout-box-r-line"
						label="Log out"
						tone="danger"
						onClick={onLogout}
					/>
				</div>
			</header>

			<main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div className="flex items-baseline gap-3">
						<h1 className="font-display text-2xl leading-none text-on-surface">Projects</h1>
						{!isLoading && list.length > 0 && (
							<span className="text-xs text-ghost tabular-nums">{list.length}</span>
						)}
					</div>
					<Button
						size="md"
						className="font-display text-lg tracking-[0.08em]"
						icon={<Icon icon="ri:add-line" width={18} />}
						onMouseDown={(event) => event.stopPropagation()}
						onClick={() => setAddOpen(true)}
					>
						New project
					</Button>
				</div>

				{isLoading && (
					<div className="flex items-center justify-center gap-3 py-16 text-sm text-on-surface-muted">
						<LoadingSpinner size={16} className="text-primary-400" /> Loading projects…
					</div>
				)}
				{error && (
					<div className="flex items-center justify-between gap-3 border-2 border-danger-500/60 bg-danger-950/30 px-4 py-3">
						<p className="text-sm text-danger-300">{errorLabel(error)}</p>
						<Button
							size="sm"
							variant="outlined"
							className="shrink-0 font-display text-base"
							isLoading={isFetching}
							onClick={() => refetch()}
						>
							Retry
						</Button>
					</div>
				)}
				{actionError && (
					<p className="border border-danger-500/60 bg-danger-950/30 px-3 py-2 text-xs text-danger-300">
						{actionError}
					</p>
				)}

				{!isLoading && !error && list.length === 0 && (
					<div className="flex flex-col items-center gap-4 border-2 border-dashed border-border bg-surface/50 px-6 py-16 text-center">
						<span className="glow font-display text-4xl text-primary-400">
							INSERT COIN<span className="blink">_</span>
						</span>
						<p className="max-w-sm text-sm leading-relaxed text-on-surface-muted">
							Clone a GitHub repo, link a local directory, or connect to a remote crush server.
						</p>
						<Button
							className="mt-1 font-display text-lg tracking-[0.08em]"
							icon={<Icon icon="ri:add-line" width={18} />}
							onMouseDown={(event) => event.stopPropagation()}
							onClick={() => setAddOpen(true)}
						>
							Add your first project
						</Button>
					</div>
				)}

				{list.length > 0 && (
					<ul className="flex flex-col gap-2">
						{list.map((project) => {
							const selectable = isSelectable(project);
							const secondary = secondaryLine(project);
							return (
								<li
									key={project.id}
									className={`group flex items-stretch border-2 transition-colors ${
										selectable
											? "border-border bg-surface hover:border-primary-500 hover:bg-raised"
											: "border-line bg-surface/60 opacity-75"
									}`}
								>
									<button
										type="button"
										disabled={!selectable}
										onClick={() => selectable && onSelect(project.id)}
										className="flex min-w-0 flex-1 items-center gap-3.5 px-4 py-3 text-left disabled:cursor-not-allowed"
									>
										<span className="flex size-10 shrink-0 items-center justify-center border border-primary-500/35 bg-primary-500/15 font-display text-2xl text-primary-400">
											{project.name.slice(0, 1).toUpperCase()}
										</span>
										<span className="min-w-0 flex-1">
											<span className="flex flex-wrap items-center gap-2">
												<span className="truncate font-display text-xl leading-none text-on-surface">
													{project.name}
												</span>
												<Chip
													size="sm"
													color="custom"
													colorClassName={MODE_META[project.mode].className}
												>
													{MODE_META[project.mode].label}
												</Chip>
												{project.status === "cloning" && (
													<span className="flex items-center gap-1 text-xs text-warning-300">
														<LoadingSpinner size={10} className="text-warning-400" />
														cloning…
													</span>
												)}
											</span>
											{secondary && (
												<span className="mt-1 block truncate font-mono text-xs text-on-surface-muted">
													{secondary}
												</span>
											)}
											{project.status === "error" && project.error && (
												<span className="mt-1 block text-xs text-danger-300">{project.error}</span>
											)}
										</span>
										{selectable && (
											<Icon
												icon="ri:arrow-right-s-line"
												width={20}
												className="shrink-0 text-ghost transition-transform group-hover:translate-x-0.5 group-hover:text-primary-400"
											/>
										)}
									</button>

									<div className="flex shrink-0 items-center border-l border-border px-1.5">
										<IconButton
											icon="ri:delete-bin-line"
											label={`Delete ${project.name}`}
											tone="danger"
											size={16}
											onClick={() => setPendingDelete(project)}
										/>
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</main>

			<Dialog
				isOpen={!!pendingDelete}
				onClose={() => setPendingDelete(undefined)}
				title={pendingDelete ? `Delete ${pendingDelete.name}?` : "Delete project?"}
				titleClassName="font-display text-3xl! leading-none!"
				containerClassName="mx-3 w-full max-w-md"
				className="w-full pixel-border bg-surface"
			>
				<p className="text-sm leading-relaxed text-on-surface-muted">
					Crush is stopped for managed projects. Files on disk are not touched.
				</p>
				<div className="mt-5 flex justify-end gap-2">
					<Button
						variant="text"
						className="font-display text-lg"
						onClick={() => setPendingDelete(undefined)}
					>
						Cancel
					</Button>
					<Button
						color="danger"
						className="font-display text-lg"
						icon={<Icon icon="ri:delete-bin-line" width={16} />}
						onClick={confirmDelete}
						isLoading={deleteProject.isPending}
					>
						Delete
					</Button>
				</div>
			</Dialog>

			{addOpen && <AddProjectDialog isOpen onClose={() => setAddOpen(false)} />}
		</div>
	);
}

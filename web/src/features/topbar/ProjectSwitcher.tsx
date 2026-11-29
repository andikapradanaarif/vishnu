import { useState } from "react";
import { Icon } from "@iconify/react";
import { Popover } from "@vishnu/ui-component/popover";
import type { Project } from "@vishnu/api-contract";
import { useProjects } from "@/hooks/queries";

interface ProjectSwitcherProps {
	project: Project;
	/** Leaves the project for the full project list. */
	onBack: () => void;
	onSelectProject: (id: string) => void;
}

/** Current-project card in the sidebar; opens a quick switcher with an
    "All projects" exit at the bottom. */
export function ProjectSwitcher({ project, onBack, onSelectProject }: ProjectSwitcherProps) {
	const { data: projects } = useProjects();
	const [open, setOpen] = useState(false);
	const location =
		project.mode === "external" ? project.upstream : (project.repo_url ?? project.path);

	return (
		<Popover
			id="project-switcher"
			position="bottom"
			isOpen={open}
			onOpenChange={setOpen}
			ariaLabel="Switch project"
			rootClassName="w-full min-w-0"
			triggerClassName="w-full"
			fullWidth
			className="pixel-border bg-surface shadow-[6px_6px_0_rgba(0,0,0,0.45)]"
			trigger={
				<span
					className={`flex w-full min-w-0 items-center gap-2.5 border-2 px-2.5 py-2 text-left transition-colors ${
						open
							? "border-primary-500 bg-raised"
							: "border-border bg-surface-alt hover:border-border-strong hover:bg-raised"
					}`}
				>
					<span className="flex size-8 shrink-0 items-center justify-center bg-primary-500/15 font-display text-xl text-primary-400">
						{project.name.slice(0, 1).toUpperCase()}
					</span>
					<span className="min-w-0 flex-1">
						<span className="block truncate font-display text-xl leading-none text-on-surface">
							{project.name}
						</span>
						{location && (
							<span className="mt-1 block truncate text-[11px] leading-none text-ghost">
								{location}
							</span>
						)}
					</span>
					<Icon
						icon="ri:expand-up-down-line"
						width={16}
						className={open ? "shrink-0 text-primary-400" : "shrink-0 text-ghost"}
					/>
				</span>
			}
		>
			<div className="flex w-full flex-col">
				<div className="eyebrow px-2 pt-1 pb-2">Switch project</div>
				<div className="flex max-h-64 flex-col gap-0.5 overflow-y-auto">
					{(projects ?? []).map((p) => {
						const active = p.id === project.id;
						const blocked = p.status === "error";
						return (
							<button
								key={p.id}
								type="button"
								disabled={blocked}
								onClick={() => {
									setOpen(false);
									if (!active) onSelectProject(p.id);
								}}
								className={`flex w-full items-center gap-2 px-2 py-2 text-left text-sm ${
									active
										? "bg-primary-500/15 text-primary-400"
										: blocked
											? "cursor-not-allowed text-ghost"
											: "text-on-surface hover:bg-raised"
								}`}
							>
								<span className="min-w-0 flex-1 truncate">{p.name}</span>
								{p.status === "cloning" && (
									<span className="shrink-0 text-[11px] uppercase text-info-400">cloning</span>
								)}
								{blocked && (
									<span className="shrink-0 text-[11px] uppercase text-danger-400">error</span>
								)}
								{active && <Icon icon="ri:check-line" width={16} className="shrink-0" />}
							</button>
						);
					})}
				</div>
				<button
					type="button"
					onClick={() => {
						setOpen(false);
						onBack();
					}}
					className="mt-1 flex w-full items-center gap-2 border-t border-border px-2 pt-2.5 pb-1.5 text-left text-sm text-on-surface-muted hover:text-primary-400"
				>
					<Icon icon="ri:layout-grid-line" width={16} className="shrink-0" />
					All projects
				</button>
			</div>
		</Popover>
	);
}

import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import type { Project } from "@vishnu/api-contract";
import { LoadingSpinner } from "@vishnu/ui-component/loadingAnimation";
import { errorLabel } from "@/utils/errors";

export function StartingProject({
	project,
	label,
	onBack,
}: {
	project?: Project;
	label: string;
	onBack: () => void;
}) {
	return (
		<div className="flex h-dvh flex-col items-center justify-center bg-cabinet px-6 text-center">
			<div className="flex w-full max-w-sm flex-col items-center gap-3 border-2 border-border bg-surface px-6 py-8 shadow-[6px_6px_0_rgba(0,0,0,0.45)]">
				<div className="flex items-center gap-3 font-display text-2xl text-primary-400">
					<LoadingSpinner size={18} className="text-primary-400" />
					<span>{label}</span>
				</div>
				{project && <p className="text-sm text-on-surface-muted">{project.name}</p>}
				<Button
					variant="text"
					size="sm"
					className="mt-2 font-display text-base"
					icon={<Icon icon="ri:arrow-left-line" width={15} />}
					onClick={onBack}
				>
					Back to projects
				</Button>
			</div>
		</div>
	);
}

export function ProjectError({
	project,
	error,
	onRetry,
	onBack,
}: {
	project?: Project;
	error: unknown;
	onRetry: () => void;
	onBack: () => void;
}) {
	const external = project?.mode === "external";
	const detail = errorLabel(error);

	return (
		<div className="flex h-dvh flex-col items-center justify-center bg-cabinet px-6 text-center">
			<div className="flex w-full max-w-md flex-col items-center gap-3 border-2 border-danger-500/70 bg-surface px-6 py-8 shadow-[6px_6px_0_rgba(0,0,0,0.45)]">
				<Icon icon="ri:error-warning-line" width={28} className="text-danger-400" />
				<p className="glow font-display text-2xl text-danger-400">
					{external ? "External server unreachable" : "Failed to start project"}
				</p>
				{project && <p className="font-display text-xl text-on-surface">{project.name}</p>}
				<p className="max-w-sm text-xs leading-relaxed text-on-surface-muted">
					{external && project?.upstream
						? `Vishnu can't reach ${project.upstream}. ${detail}`
						: detail}
				</p>
				<div className="mt-3 flex flex-wrap justify-center gap-2">
					<Button
						className="font-display text-base tracking-[0.06em]"
						icon={<Icon icon="ri:refresh-line" width={15} />}
						onClick={onRetry}
					>
						Retry
					</Button>
					<Button
						variant="outlined"
						className="font-display text-base tracking-[0.06em]"
						icon={<Icon icon="ri:arrow-left-line" width={15} />}
						onClick={onBack}
					>
						Back to projects
					</Button>
				</div>
			</div>
		</div>
	);
}

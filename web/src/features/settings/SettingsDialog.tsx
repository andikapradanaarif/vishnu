import { useState } from "react";
import { Icon } from "@iconify/react";
import { Dialog } from "@vishnu/ui-component/dialog";
import { Switch } from "@vishnu/ui-component";
import { Button } from "@vishnu/ui-component/button";
import {
	useConfig,
	useCrushVersion,
	useSessions,
	useSetProjectPermissionsSkip,
	useSetSessionPermissionsSkip,
	useSetSkillConfigDisabled,
	useSetSkillDisabled,
	useSkillRepoToggles,
	useSkills,
} from "../../hooks/queries";
import { AgentModelControls } from "../topbar/AgentModelControls";
import { errorLabel } from "../../utils/errors";
import { clamp } from "../../utils/format";
import type { SkillInfo } from "@vishnu/api-contract";

interface SettingsDialogProps {
	/** Project id — the workspace default is persisted on the project row. */
	pid: string;
	wid: string;
	/** Active room; when set the dialog also shows that room's override. */
	sid?: string;
	/** The project's persisted workspace default (from the registry). */
	workspaceSkip: boolean;
	isOpen: boolean;
	onClose: () => void;
}

/** Workspace settings: defaults for model, permissions, and repo skills. */
export function SettingsDialog({
	pid,
	wid,
	sid,
	workspaceSkip,
	isOpen,
	onClose,
}: SettingsDialogProps) {
	const setWorkspaceSkip = useSetProjectPermissionsSkip(wid);
	const setSessionSkip = useSetSessionPermissionsSkip(wid, sid);
	const { data: sessions } = useSessions(wid);
	const { data: version } = useCrushVersion(pid);
	const session = sid ? sessions?.find((s) => s.id === sid) : undefined;
	const override = session?.permission_skip;
	const effective = override ?? workspaceSkip;

	const error = setWorkspaceSkip.error ?? setSessionSkip.error;

	return (
		<Dialog
			isOpen={isOpen}
			onClose={onClose}
			title="Project settings"
			titleClassName="font-display text-3xl! leading-none!"
			containerClassName="mx-3 w-full max-w-2xl"
			className="mb-16 w-full pixel-border bg-surface sm:mb-24"
		>
			<section>
				<div className="flex items-center gap-2">
					<Icon icon="ri:cpu-line" width={16} className="text-primary-400" />
					<h3 className="font-display text-xl leading-none text-on-surface">
						Default agent &amp; model
					</h3>
				</div>
				<p className="mt-1.5 text-xs leading-relaxed text-on-surface-muted">
					Inherited by every session in this project. Individual sessions can override the model and
					effort right from the composer bar.
				</p>
				<div className="mt-3.5 flex flex-col gap-3">
					<AgentModelControls
						size="sm"
						pid={pid}
						wid={wid}
						showLabels
						agentClassName="w-full"
						modelClassName="w-full"
						effortClassName="w-full"
					/>
				</div>
			</section>

			<section className="mt-6 border-t-2 border-border pt-5">
				<div className="flex items-center gap-2">
					<Icon icon="ri:shield-check-line" width={16} className="text-primary-400" />
					<h3 className="font-display text-xl leading-none text-on-surface">Permissions</h3>
				</div>
				<p className="mt-1.5 text-xs leading-relaxed text-on-surface-muted">
					When auto-approve is on, crush runs tools — including destructive commands — without
					asking. Persisted per project across restarts.
				</p>

				<div className="mt-3.5 flex items-center justify-between gap-3 border border-border bg-surface-alt px-3 py-2.5">
					<div className="min-w-0">
						<label
							htmlFor="settings-skip-permissions"
							className="block cursor-pointer text-sm text-on-surface"
						>
							Auto-approve all tools
						</label>
						<p className="mt-0.5 text-xs text-ghost">
							{workspaceSkip
								? "On — all tool requests are granted automatically."
								: "Off — each tool request shows a permission card."}
						</p>
					</div>
					<Switch
						name="settings-skip-permissions"
						checked={workspaceSkip}
						onChange={(value) => setWorkspaceSkip.mutate({ id: pid, skip: value })}
					/>
				</div>

				{sid && (
					<div className="mt-3 flex items-center justify-between gap-3 border border-border bg-surface-alt px-3 py-2.5">
						<div className="min-w-0">
							<div className="text-sm text-on-surface">Current session override</div>
							<p className="mt-0.5 text-xs leading-relaxed text-ghost">
								{override == null
									? `Following workspace default (${effective ? "auto-approve" : "ask"}).`
									: `Pinned to ${override ? "auto-approve" : "ask"} for this session.`}{" "}
								Toggle quickly from the composer shield button or{" "}
								<span className="text-primary-400">/skip</span>.
							</p>
						</div>
						<Button
							variant="outlined"
							size="sm"
							disabled={override == null || setSessionSkip.isPending}
							onClick={() => setSessionSkip.mutate(null)}
							className="shrink-0 font-display text-base"
						>
							Reset
						</Button>
					</div>
				)}

				{error && <p className="mt-2 text-xs text-danger-400">{errorLabel(error)}</p>}
			</section>

			<SkillsSection wid={wid} />

			{version && (
				<div
					className="mt-6 flex items-center justify-between border-t-2 border-border pt-3 text-xs text-ghost"
					title={`commit ${version.commit} · ${version.platform} · ${version.go_version}`}
				>
					<span>Engine</span>
					<span className="font-mono text-on-surface-muted">crush {version.version}</span>
				</div>
			)}
		</Dialog>
	);
}

/**
 * Workspace skills: the switch is the repo-scoped override — a repo
 * "enabled" override wins over a global (`options.disabled_skills`)
 * disable, a repo disable hides an otherwise-visible skill. The text
 * button flips the global flag for every repo.
 */
function SkillsSection({ wid }: { wid: string }) {
	const skills = useSkills(wid);
	const { disabled, enabled } = useSkillRepoToggles(wid);
	const config = useConfig(wid);
	const setDisabled = useSetSkillDisabled(wid);
	const setConfigDisabled = useSetSkillConfigDisabled(wid);
	const [expanded, setExpanded] = useState(false);

	const configDisabled = new Set(config.data?.options?.disabled_skills ?? []);
	const repoDisabled = new Set(disabled.data ?? []);
	const repoEnabled = new Set(enabled.data ?? []);

	// The visible list only covers active skills — union it with every
	// override list so a disabled skill still has a row to re-enable from.
	const byName = new Map<string, { info?: SkillInfo }>();
	for (const s of skills.data ?? []) byName.set(s.name, { info: s });
	for (const name of [...repoDisabled, ...repoEnabled, ...configDisabled]) {
		if (!byName.has(name)) byName.set(name, {});
	}
	if (byName.size === 0) return null;

	const pending = setDisabled.isPending || setConfigDisabled.isPending;
	const error = setDisabled.error ?? setConfigDisabled.error;

	return (
		<section className="mt-6 border-t-2 border-border pt-5">
			<div className="flex items-center justify-between gap-3">
				<div className="flex items-center gap-2">
					<Icon icon="ri:sparkling-line" width={16} className="text-primary-400" />
					<h3 className="font-display text-xl leading-none text-on-surface">Skills</h3>
					<span className="text-xs text-ghost tabular-nums">{byName.size}</span>
				</div>
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded((value) => !value)}
					className="flex items-center gap-1 text-xs text-primary-400 underline decoration-dotted underline-offset-2 hover:text-primary-300"
				>
					{expanded ? "Collapse" : "Expand"}
					<Icon icon={expanded ? "ri:arrow-up-s-line" : "ri:arrow-down-s-line"} width={14} />
				</button>
			</div>
			<p className="mt-1.5 text-xs leading-relaxed text-on-surface-muted">
				Skills visible to the agent in this repository. The switch overrides this project only.
			</p>
			{expanded && (
				<div className="mt-3.5 flex flex-col gap-2">
					{[...byName.entries()].map(([name, { info }]) => {
						const globallyOff = configDisabled.has(name);
						const repoOn = !repoDisabled.has(name) && (!globallyOff || repoEnabled.has(name));
						return (
							<div
								key={name}
								className="flex items-start justify-between gap-3 border border-border bg-surface-alt px-3 py-2.5"
							>
								<div className="min-w-0">
									<div className="text-sm text-on-surface">{info?.label || name}</div>
									{info?.description && (
										<div className="mt-0.5 text-xs leading-relaxed text-on-surface-muted">
											{clamp(info.description, 110)}
										</div>
									)}
									<div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-ghost">
										{info?.source && (
											<span className="border border-border px-1.5 py-0.5">{info.source}</span>
										)}
										{globallyOff && <span className="text-warning-300">off globally</span>}
										{!globallyOff && repoEnabled.has(name) && (
											<span className="text-info-300">repo override: on</span>
										)}
										<button
											type="button"
											disabled={pending}
											onClick={() => setConfigDisabled.mutate({ name, disabled: !globallyOff })}
											className="underline decoration-dotted underline-offset-2 hover:text-primary-400"
										>
											{globallyOff ? "Enable everywhere" : "Disable everywhere"}
										</button>
									</div>
								</div>
								<Switch
									name={`skill-${name}`}
									checked={repoOn}
									onChange={(value) => setDisabled.mutate({ name, disabled: !value })}
								/>
							</div>
						);
					})}
				</div>
			)}
			{error && <p className="mt-2 text-xs text-danger-400">{errorLabel(error)}</p>}
		</section>
	);
}

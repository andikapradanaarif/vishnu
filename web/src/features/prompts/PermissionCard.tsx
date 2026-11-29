import { useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import { useGrantPermission } from "@/hooks/queries";
import type { PermissionRequest } from "@vishnu/api-contract";
import { clamp, prettyJson } from "@/utils/format";

interface PermissionCardProps {
	wid: string;
	request: PermissionRequest;
}

/** Pinned at the end of the transcript while the agent awaits permission. */
export function PermissionCard({ wid, request }: PermissionCardProps) {
	const grant = useGrantPermission(wid);
	const [expanded, setExpanded] = useState(true);
	const respond = (action: "allow" | "allow_session" | "deny") =>
		grant.mutate({ permission: request, action });

	const paramsText =
		request.params === undefined || request.params === null
			? ""
			: typeof request.params === "string"
				? request.params
				: prettyJson(JSON.stringify(request.params));

	return (
		<div className="w-full">
			<details
				open={expanded}
				onToggle={(e) => setExpanded(e.currentTarget.open)}
				className="group border-2 border-pink-500/80 bg-surface shadow-[6px_6px_0_rgba(0,0,0,0.4)]"
			>
				<summary className="flex cursor-pointer list-none items-center gap-2.5 bg-pink-950/35 px-4 py-2.5 select-none [&::-webkit-details-marker]:hidden">
					<Icon
						icon="ri:arrow-right-s-line"
						width={18}
						className="shrink-0 text-pink-300 transition-transform group-open:rotate-90"
					/>
					<Icon icon="ri:shield-keyhole-line" width={18} className="shrink-0 text-pink-400" />
					<span className="min-w-0 flex-1 font-display text-xl leading-none text-pink-200">
						Permission required
					</span>
					<span className="shrink-0 border border-pink-500/50 bg-pink-950/60 px-2 py-0.5 font-mono text-xs text-pink-300">
						{request.tool_name}
					</span>
				</summary>

				<div className="border-t-2 border-pink-500/40 px-4 py-3.5">
					{request.description && (
						<p className="text-sm leading-relaxed text-on-surface">{request.description}</p>
					)}
					{request.path && (
						<p className="mt-1.5 flex items-center gap-1.5 font-mono text-xs break-all text-on-surface-muted">
							<Icon icon="ri:folder-open-line" width={14} className="shrink-0 text-ghost" />
							{request.path}
						</p>
					)}
					{paramsText && (
						<pre className="mt-2.5 max-h-40 overflow-auto border border-border bg-cabinet p-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-on-surface-muted">
							{clamp(paramsText, 1200)}
						</pre>
					)}
					<div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border pt-3">
						<Button
							size="sm"
							className="font-display text-base tracking-[0.06em]"
							icon={<Icon icon="ri:check-line" width={16} />}
							onClick={() => respond("allow")}
							isLoading={grant.isPending}
						>
							Allow once
						</Button>
						<Button
							size="sm"
							variant="outlined"
							className="font-display text-base tracking-[0.06em]"
							icon={<Icon icon="ri:check-double-line" width={16} />}
							onClick={() => respond("allow_session")}
							isLoading={grant.isPending}
						>
							Allow session
						</Button>
						<Button
							size="sm"
							variant="text"
							color="danger"
							className="ml-auto font-display text-base tracking-[0.06em]"
							icon={<Icon icon="ri:close-line" width={16} />}
							onClick={() => respond("deny")}
							isLoading={grant.isPending}
						>
							Deny
						</Button>
					</div>
					{grant.isError && (
						<p className="mt-2 text-xs text-danger-400">
							Couldn&apos;t send the answer — {grant.error?.message}
						</p>
					)}
				</div>
			</details>
		</div>
	);
}

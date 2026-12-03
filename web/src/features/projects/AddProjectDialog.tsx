import { useState, type FormEvent } from "react";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import { Dialog } from "@vishnu/ui-component/dialog";
import { Input } from "@vishnu/ui-component/input";
import { Tabs, type Tab } from "@vishnu/ui-component/tabs";
import { ApiError } from "@vishnu/api-contract/client";
import { useCreateProject } from "@/hooks/queries";
import { errorLabel } from "@/utils/errors";
import type { CreateProjectRequest } from "@vishnu/api-contract";

type Source = "github" | "link" | "external";

const SOURCE_TABS: [Tab<Source>, Tab<Source>, Tab<Source>] = [
	{ value: "github", label: "GitHub" },
	{ value: "link", label: "Local path" },
	{ value: "external", label: "Remote server" },
];

interface AddProjectDialogProps {
	isOpen: boolean;
	onClose: () => void;
}

function createError(error: unknown): string {
	if (error instanceof ApiError) {
		if (error.status === 409) return "This project is already registered.";
		if (error.status === 403) return "Server can't reach that repo — check its git credentials.";
		if (error.code === "invalid_path") return "Directory not found on the server.";
	}
	return errorLabel(error, "Couldn't create the project — try again.");
}

/** Three source tabs; exactly one source field is sent per create. */
export function AddProjectDialog({ isOpen, onClose }: AddProjectDialogProps) {
	const create = useCreateProject();
	const [source, setSource] = useState<Source>("github");
	const [name, setName] = useState("");
	const [repoUrl, setRepoUrl] = useState("");
	const [path, setPath] = useState("");
	const [upstream, setUpstream] = useState("");
	const [workspacePath, setWorkspacePath] = useState("");
	const [fieldError, setFieldError] = useState<string>();
	const [error, setError] = useState<string>();

	const reset = () => {
		setSource("github");
		setName("");
		setRepoUrl("");
		setPath("");
		setUpstream("");
		setWorkspacePath("");
		setFieldError(undefined);
		setError(undefined);
	};

	const close = () => {
		if (create.isPending) return;
		reset();
		onClose();
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const req: CreateProjectRequest = {};
		if (name.trim()) req.name = name.trim();

		if (source === "github") {
			if (!repoUrl.trim()) {
				setFieldError("Enter a repository (e.g. owner/repo).");
				return;
			}
			req.repo_url = repoUrl.trim();
		} else if (source === "link") {
			const value = path.trim();
			if (!value || !value.startsWith("/")) {
				setFieldError("Enter an absolute path on the server.");
				return;
			}
			req.path = value;
		} else {
			const value = upstream.trim();
			if (!value || !/^https?:\/\//.test(value)) {
				setFieldError("Enter a valid http(s) URL.");
				return;
			}
			req.upstream = value;
			const pin = workspacePath.trim();
			if (pin) {
				if (!pin.startsWith("/")) {
					setFieldError("The workspace path must be absolute on the remote server.");
					return;
				}
				req.path = pin;
			}
		}

		setFieldError(undefined);
		setError(undefined);
		create.mutate(req, {
			onSuccess: close,
			onError: (err) => setError(createError(err)),
		});
	};

	return (
		<Dialog
			isOpen={isOpen}
			onClose={close}
			title="New project"
			titleClassName="font-display text-3xl! leading-none!"
			containerClassName="mx-3 w-full max-w-xl"
			className="w-full pixel-border bg-surface"
		>
			<form className="flex flex-col gap-5" onSubmit={submit}>
				<Tabs
					id="project-source"
					items={SOURCE_TABS}
					active={source}
					className="font-display text-lg"
					onChange={(value) => {
						setSource(value);
						setFieldError(undefined);
						setError(undefined);
					}}
				/>

				<div className="min-h-[96px]">
					{source === "github" && (
						<Input
							name="repo_url"
							label="Repository"
							placeholder="owner/repo"
							value={repoUrl}
							onChange={(event) => setRepoUrl(event.target.value)}
							message="Access is checked on the server before cloning."
						/>
					)}

					{source === "link" && (
						<Input
							name="path"
							label="Path"
							placeholder="/srv/repos/my-project"
							value={path}
							onChange={(event) => setPath(event.target.value)}
							message="Absolute path to an existing directory on the server."
						/>
					)}

					{source === "external" && (
						<div className="flex flex-col gap-3">
							<Input
								name="upstream"
								label="Upstream URL"
								placeholder="http://127.0.0.1:9201"
								value={upstream}
								onChange={(event) => setUpstream(event.target.value)}
								message="Vishnu proxies requests to it without managing its lifecycle."
							/>
							<Input
								name="workspace_path"
								label="Workspace path (optional)"
								placeholder="/srv/repos/my-project"
								value={workspacePath}
								onChange={(event) => setWorkspacePath(event.target.value)}
								message="Required when the server hosts more than one workspace."
							/>
						</div>
					)}
				</div>

				<Input
					name="name"
					label="Display name (optional)"
					placeholder="Defaults to the repo slug or directory name"
					value={name}
					onChange={(event) => setName(event.target.value)}
				/>

				{(fieldError || error) && (
					<p className="border border-danger-500/60 bg-danger-950/30 px-3 py-2 text-xs text-danger-300">
						{fieldError ?? error}
					</p>
				)}

				<div className="mt-1 flex justify-end gap-2 border-t border-border pt-4">
					<Button
						variant="text"
						type="button"
						className="font-display text-lg"
						onClick={close}
						disabled={create.isPending}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						className="font-display text-lg tracking-[0.06em]"
						icon={<Icon icon="ri:add-line" width={16} />}
						isLoading={create.isPending}
					>
						Create project
					</Button>
				</div>
			</form>
		</Dialog>
	);
}

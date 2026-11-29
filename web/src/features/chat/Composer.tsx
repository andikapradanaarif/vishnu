import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "@tanstack/react-router";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import type { TextContent } from "@vishnu/api-contract";
import {
	useCancelRun,
	useClearPrompts,
	useCreateSession,
	useInitProject,
	useMessages,
	useNeedsInit,
	usePermissionsSkip,
	useRunShell,
	useSendPrompt,
	useSessions,
	useSetSessionPermissionsSkip,
	useSummarize,
} from "@/hooks/queries";
import { errorLabel } from "@/utils/errors";
import { clamp } from "@/utils/format";
import { AgentModelControls } from "@/features/topbar/AgentModelControls";
import { IconButton } from "@/features/shell/IconButton";

interface ComposerProps {
	wid: string;
	sid: string;
	busy: boolean;
}

interface SlashCommand {
	name: string;
	hint?: string;
	desc: string;
	/** true = selecting fills `/name ` and waits for an argument. */
	takesArg?: boolean;
	run: (arg: string) => void;
}

export function Composer({ wid, sid, busy }: ComposerProps) {
	const [value, setValue] = useState("");
	const [menuIdx, setMenuIdx] = useState(0);
	const [menuDismissed, setMenuDismissed] = useState(false);
	const [cmdMsg, setCmdMsg] = useState<{ ok: boolean; text: string } | null>(null);
	const [shellOut, setShellOut] = useState<{ cmd: string; output: string; code: number } | null>(
		null,
	);
	const sendPrompt = useSendPrompt(wid);
	const cancelRun = useCancelRun(wid);
	const needsInit = useNeedsInit(wid);
	const initProject = useInitProject(wid);
	const summarize = useSummarize(wid);
	const runShell = useRunShell(wid);
	const clearPrompts = useClearPrompts(wid);
	const skip = usePermissionsSkip(wid);
	const setSessionSkip = useSetSessionPermissionsSkip(wid, sid);
	const { data: sessions } = useSessions(wid);
	const session = sessions?.find((s) => s.id === sid);
	// Tri-state: session.permission_skip wins over the workspace flag;
	// absent means this room inherits the default.
	const skipOverride = session?.permission_skip;
	const skipEffective = skipOverride ?? skip.data?.skip ?? false;
	const createSession = useCreateSession(wid);
	const navigate = useNavigate();
	const { projectId } = useParams({ strict: false }) as { projectId?: string };
	const areaRef = useRef<HTMLTextAreaElement>(null);

	// Drafts persist per session so switching rooms and back doesn't lose
	// an in-progress message; every write path funnels through setDraft
	// so storage always tracks what's in the box.
	const draftKey = `vishnu:draft:${wid}:${sid}`;
	const setDraft = (v: string) => {
		setValue(v);
		if (v) localStorage.setItem(draftKey, v);
		else localStorage.removeItem(draftKey);
	};

	// Sent-prompt history for ArrowUp recall — steps back from the newest
	// user text part; `null` while the box holds a fresh (non-browsed)
	// draft. browsedDraft stashes the draft in progress when browsing
	// begins so ArrowDown past the newest entry restores it.
	const { data: messages } = useMessages(wid, sid);
	const history = useMemo(() => {
		const out: string[] = [];
		for (const m of messages ?? []) {
			if (m.role !== "user") continue;
			for (const p of m.parts) {
				if (p.type !== "text") continue;
				const d = p.data as TextContent;
				if (d.hidden) continue;
				const text = d.text?.trim();
				if (text) out.push(text);
			}
		}
		return out;
	}, [messages]);
	const [historyIdx, setHistoryIdx] = useState<number | null>(null);
	const browsedDraft = useRef("");

	const autogrow = () => {
		const el = areaRef.current;
		if (!el) return;
		el.style.height = "auto";
		el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
	};

	// The composer isn't remounted on session switches — swap in the new
	// room's stored draft and drop the rest of the per-session scratch
	// state (notices, shell output, browsing) so nothing leaks across.
	useEffect(() => {
		setValue(localStorage.getItem(draftKey) ?? "");
		setCmdMsg(null);
		setShellOut(null);
		setMenuDismissed(false);
		setHistoryIdx(null);
		requestAnimationFrame(autogrow);
	}, [draftKey]);

	const recall = (dir: 1 | -1) => {
		if (dir === 1) {
			const next = historyIdx === null ? 0 : historyIdx + 1;
			if (next >= history.length) return;
			if (historyIdx === null) browsedDraft.current = value;
			setHistoryIdx(next);
			setDraft(history[history.length - 1 - next]);
		} else {
			if (historyIdx === null) return;
			const next = historyIdx - 1;
			setHistoryIdx(next < 0 ? null : next);
			setDraft(next < 0 ? browsedDraft.current : history[history.length - 1 - next]);
		}
		requestAnimationFrame(() => {
			const el = areaRef.current;
			el?.setSelectionRange(el.value.length, el.value.length);
			autogrow();
		});
	};

	const cmdNotice = (ok: boolean, text: string) => setCmdMsg({ ok, text });

	const commands: SlashCommand[] = [
		{
			name: "init",
			desc: needsInit.data?.needs_init
				? "scan the project and write agent guidance"
				: "re-run the project scan — a context file already exists",
			run: () =>
				initProject.mutate(sid, {
					onSuccess: () => cmdNotice(true, "init run started"),
					onError: (e) => cmdNotice(false, `init failed: ${errorLabel(e)}`),
				}),
		},
		{
			name: "summarize",
			desc: "compact this session's history",
			run: () =>
				summarize.mutate(sid, {
					onSuccess: () => cmdNotice(true, "summarize requested"),
					onError: (e) => cmdNotice(false, `summarize failed: ${errorLabel(e)}`),
				}),
		},
		{
			name: "new",
			desc: "start a new session",
			run: () =>
				createSession.mutate(undefined, {
					onSuccess: (s) =>
						navigate({
							to: "/projects/$projectId/sessions/$sessionId",
							params: { projectId: projectId!, sessionId: s.id },
						}),
					onError: (e) => cmdNotice(false, `new session failed: ${errorLabel(e)}`),
				}),
		},
		{
			name: "shell",
			hint: "<cmd>",
			desc: "run a shell command in the project",
			takesArg: true,
			run: (arg) => {
				if (!arg) {
					cmdNotice(false, "usage: /shell <command>");
					return;
				}
				setShellOut(null);
				const isFirstMessage = session ? session.message_count === 0 : messages?.length === 0;
				runShell.mutate(
					{ sid, command: arg, isFirstMessage },
					{
						onSuccess: (r) => setShellOut({ cmd: arg, output: r.output, code: r.exit_code }),
						onError: (e) => cmdNotice(false, `shell failed: ${errorLabel(e)}`),
					},
				);
			},
		},
		{
			name: "clear",
			desc: "drop queued prompts for this session",
			run: () =>
				clearPrompts.mutate(sid, {
					onSuccess: () => cmdNotice(true, "queued prompts cleared"),
					onError: (e) => cmdNotice(false, `clear failed: ${errorLabel(e)}`),
				}),
		},
		{
			name: "skip",
			hint: "[inherit]",
			desc: `auto-approve ${skipEffective ? "on" : "off"} (${
				skipOverride != null ? "this session" : "workspace default"
			}) — toggle for this room`,
			run: (arg) => {
				if (arg === "inherit") {
					setSessionSkip.mutate(null, {
						onSuccess: () => cmdNotice(true, "auto-approve follows the workspace default"),
						onError: (e) => cmdNotice(false, `reset failed: ${errorLabel(e)}`),
					});
					return;
				}
				setSessionSkip.mutate(!skipEffective, {
					onSuccess: () =>
						cmdNotice(true, `auto-approve ${!skipEffective ? "on" : "off"} for this session`),
					onError: (e) => cmdNotice(false, `toggle failed: ${errorLabel(e)}`),
				});
			},
		},
	];

	// The palette lives only while the input is a single `/token` — once a
	// space lands the first word is a committed command name, and Enter
	// dispatches it instead of picking from the menu.
	const slashToken = /^\/[\w-]*$/.test(value);
	const filtered = slashToken
		? commands.filter((c) => c.name.startsWith(value.slice(1).toLowerCase()))
		: [];
	const menuOpen = filtered.length > 0 && !menuDismissed;
	const activeIdx = filtered.length
		? ((menuIdx % filtered.length) + filtered.length) % filtered.length
		: 0;

	const pick = (cmd: SlashCommand) => {
		if (cmd.takesArg) {
			setDraft(`/${cmd.name} `);
			requestAnimationFrame(() => {
				autogrow();
				areaRef.current?.focus();
			});
			return;
		}
		setDraft("");
		setShellOut(null);
		requestAnimationFrame(autogrow);
		cmd.run("");
	};

	const runSlash = (prompt: string): boolean => {
		const m = prompt.match(/^\/(\S+)\s*(.*)$/s);
		const cmd = m && commands.find((c) => c.name === m[1].toLowerCase());
		if (!cmd) return false;
		setDraft("");
		setShellOut(null);
		requestAnimationFrame(autogrow);
		cmd.run(m![2]?.trim() ?? "");
		return true;
	};

	const send = () => {
		const prompt = value.trim();
		if (!prompt || sendPrompt.isPending) return;
		setCmdMsg(null);
		setHistoryIdx(null);
		if (runSlash(prompt)) return;
		setDraft("");
		setShellOut(null);
		requestAnimationFrame(autogrow);
		sendPrompt.mutate(
			{
				session_id: sid,
				prompt,
				run_id: crypto.randomUUID(),
			},
			{ onError: () => setDraft(prompt) },
		);
	};

	const toggleAutoApprove = () =>
		setSessionSkip.mutate(!skipEffective, {
			onSuccess: () =>
				cmdNotice(true, `auto-approve ${!skipEffective ? "on" : "off"} for this session`),
			onError: (e) => cmdNotice(false, `toggle failed: ${errorLabel(e)}`),
		});

	const openCommands = () => {
		setDraft("/");
		setMenuIdx(0);
		setMenuDismissed(false);
		requestAnimationFrame(() => {
			areaRef.current?.focus();
			autogrow();
		});
	};

	const canSend = value.trim().length > 0;

	return (
		<div className="safe-bottom shrink-0 bg-cabinet px-3 pt-2 sm:px-6">
			<div className="relative mx-auto w-full max-w-3xl min-w-0">
				{menuOpen && (
					<div
						role="listbox"
						aria-label="Slash commands"
						className="absolute bottom-full left-0 z-20 mb-2 w-full max-w-lg border-2 border-border-strong bg-surface shadow-[6px_6px_0_rgba(0,0,0,0.45)]"
					>
						<div className="eyebrow border-b border-border px-3 py-2">Commands</div>
						{filtered.map((cmd, i) => (
							<button
								key={cmd.name}
								type="button"
								role="option"
								aria-selected={i === activeIdx}
								onMouseEnter={() => setMenuIdx(i)}
								onClick={() => pick(cmd)}
								className={`flex w-full items-baseline gap-3 border-l-2 px-3 py-2 text-left ${
									i === activeIdx
										? "border-primary-400 bg-primary-500/15 text-on-surface"
										: "border-transparent text-on-surface-muted"
								}`}
							>
								<span className="w-28 shrink-0 font-display text-lg leading-none text-primary-400">
									/{cmd.name}
									{cmd.hint && <span className="text-ghost"> {cmd.hint}</span>}
								</span>
								<span className="min-w-0 flex-1 truncate text-xs">{cmd.desc}</span>
							</button>
						))}
						<div className="flex items-center gap-3 border-t border-border px-3 py-1.5 text-[11px] text-ghost">
							<span>
								<span className="kbd">↑</span> <span className="kbd">↓</span> select
							</span>
							<span>
								<span className="kbd">Enter</span> run
							</span>
							<span>
								<span className="kbd">Esc</span> close
							</span>
						</div>
					</div>
				)}

				{shellOut && (
					<div className="absolute bottom-full left-0 z-10 mb-2 w-full border-2 border-border-strong bg-cabinet font-mono text-xs shadow-[6px_6px_0_rgba(0,0,0,0.45)]">
						<div className="flex items-center justify-between gap-2 border-b border-border px-3 py-1.5">
							<span className="min-w-0 truncate text-success-400">$ {shellOut.cmd}</span>
							<span className="flex shrink-0 items-center gap-2">
								<span className={shellOut.code === 0 ? "text-ghost" : "text-danger-400"}>
									exit {shellOut.code}
								</span>
								<button
									type="button"
									onClick={() => setShellOut(null)}
									className="p-0.5 text-ghost hover:text-on-surface"
									aria-label="Dismiss shell output"
									title="Dismiss"
								>
									<Icon icon="ri:close-line" width={16} />
								</button>
							</span>
						</div>
						{shellOut.output && (
							<pre className="max-h-56 overflow-auto px-3 py-2 leading-relaxed whitespace-pre-wrap text-on-surface-muted">
								{clamp(shellOut.output, 4000)}
							</pre>
						)}
					</div>
				)}

				<div className="border-2 border-border bg-surface transition-colors focus-within:border-primary-500">
					<textarea
						ref={areaRef}
						rows={1}
						value={value}
						aria-label="Message"
						placeholder={busy ? "Agent is working — messages will queue…" : "Message the agent…"}
						onChange={(e) => {
							setDraft(e.target.value);
							setMenuIdx(0);
							setMenuDismissed(false);
							setHistoryIdx(null);
							autogrow();
						}}
						onKeyDown={(e) => {
							if (menuOpen) {
								if (e.key === "ArrowDown") {
									e.preventDefault();
									setMenuIdx((i) => i + 1);
									return;
								}
								if (e.key === "ArrowUp") {
									e.preventDefault();
									setMenuIdx((i) => i - 1);
									return;
								}
								if (e.key === "Escape") {
									e.preventDefault();
									setMenuDismissed(true);
									return;
								}
								if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
									e.preventDefault();
									pick(filtered[activeIdx]);
									return;
								}
							}
							// Readline-style recall: ArrowUp on the first line steps
							// back through sent prompts, ArrowDown walks toward the
							// draft that was in progress. Once browsing, arrows cycle
							// unconditionally — caret is pinned to the end anyway.
							if (e.key === "ArrowUp") {
								const el = e.currentTarget;
								const onFirstLine =
									el.selectionStart === el.selectionEnd &&
									!el.value.slice(0, el.selectionStart).includes("\n");
								if (historyIdx !== null || (onFirstLine && history.length > 0)) {
									e.preventDefault();
									recall(1);
								}
								return;
							}
							if (e.key === "ArrowDown" && historyIdx !== null) {
								e.preventDefault();
								recall(-1);
								return;
							}
							if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
								e.preventDefault();
								send();
							}
						}}
						className="composer-input block max-h-[240px] min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 pb-2 text-[15px] leading-relaxed text-on-surface outline-none placeholder:text-ghost"
					/>

					<div className="flex items-center gap-1 px-1.5 pb-1.5">
						<div className="no-scrollbar flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
							{projectId && (
								<AgentModelControls
									pid={projectId}
									wid={wid}
									sid={sid}
									size="sm"
									agentClassName="select-ghost w-24 shrink-0"
									modelClassName="select-ghost w-40 shrink-0 sm:w-56"
									effortClassName="select-ghost w-28 shrink-0"
								/>
							)}
							<button
								type="button"
								onClick={toggleAutoApprove}
								disabled={setSessionSkip.isPending}
								aria-pressed={skipEffective}
								title={
									skipEffective
										? `Auto-approve is on (${skipOverride != null ? "this session" : "workspace default"}) — click to ask before tools run`
										: "Tools ask for permission — click to auto-approve in this session"
								}
								className={`flex h-8 shrink-0 items-center gap-1.5 border px-2 text-xs transition-colors ${
									skipEffective
										? "border-warning-500/50 bg-warning-950/40 text-warning-300 hover:border-warning-400"
										: "border-transparent text-on-surface-muted hover:border-border-strong hover:bg-raised"
								}`}
							>
								<Icon
									icon={skipEffective ? "ri:shield-flash-line" : "ri:shield-check-line"}
									width={15}
								/>
								<span className="hidden sm:inline">{skipEffective ? "Auto-approve" : "Ask"}</span>
							</button>
							<IconButton
								icon="ri:slash-commands-2"
								label="Commands"
								size={16}
								className="size-8"
								onClick={openCommands}
							/>
						</div>

						<span className="hidden shrink-0 items-center gap-1 pr-2 text-[11px] text-ghost lg:flex">
							<span className="kbd">Enter</span> send
							<span className="ml-1.5 kbd">⇧ Enter</span> newline
						</span>

						{busy && (
							<Button
								size="sm"
								variant="outlined"
								color="danger"
								className="h-8 shrink-0 font-display text-base"
								icon={<Icon icon="ri:stop-fill" width={14} />}
								onClick={() => cancelRun.mutate(sid)}
								isLoading={cancelRun.isPending}
								title="Stop the current run"
							>
								Stop
							</Button>
						)}
						{(!busy || canSend) && (
							<Button
								size="sm"
								className="size-8 shrink-0 justify-center !px-0"
								onClick={send}
								disabled={!canSend}
								isLoading={sendPrompt.isPending}
								aria-label={busy ? "Queue message" : "Send message"}
								title={busy ? "Queue message" : "Send (Enter)"}
							>
								<Icon icon="ri:arrow-up-line" width={18} />
							</Button>
						)}
					</div>
				</div>

				{(sendPrompt.isError || cmdMsg) && (
					<div className="mt-1.5 flex flex-col gap-0.5 px-1 text-xs">
						{sendPrompt.isError && (
							<p className="text-danger-400">Failed to send: {errorLabel(sendPrompt.error)}</p>
						)}
						{cmdMsg && (
							<p className={cmdMsg.ok ? "text-success-400" : "text-danger-400"}>{cmdMsg.text}</p>
						)}
					</div>
				)}
			</div>
		</div>
	);
}

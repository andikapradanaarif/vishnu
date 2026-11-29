import { useState } from "react";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import { useAnswerQuestions, useCancelQuestions } from "@/hooks/queries";
import { clamp } from "@/utils/format";
import type { QuestionItem, QuestionRequest, QuestionResponseItem } from "@vishnu/api-contract";

interface QuestionCardProps {
	wid: string;
	request: QuestionRequest;
}

interface Draft {
	selected: string[];
	text: string;
	yes: boolean | undefined;
}

const emptyDraft: Draft = { selected: [], text: "", yes: undefined };

/** Renders a batch of the agent's question-tool prompts as a form. */
export function QuestionCard({ wid, request }: QuestionCardProps) {
	const answer = useAnswerQuestions(wid);
	const cancel = useCancelQuestions(wid);
	const [drafts, setDrafts] = useState<Record<string, Draft>>({});
	const [expanded, setExpanded] = useState(true);

	const setDraft = (qid: string, patch: Partial<Draft>) =>
		setDrafts((d) => ({ ...d, [qid]: { ...(d[qid] ?? emptyDraft), ...patch } }));

	const submit = () => {
		const responses: QuestionResponseItem[] = request.questions.map((q) => {
			const d = drafts[q.id] ?? emptyDraft;
			return {
				request_id: q.id,
				...(d.selected.length > 0 && { selected_ids: d.selected }),
				...(d.text && { fill_in_text: d.text }),
				...(d.yes !== undefined && { yes: d.yes }),
			};
		});
		answer.mutate({ batch_request_id: request.id, responses });
	};

	const answeredCount = request.questions.filter(
		(q) => answerSummary(q, drafts[q.id] ?? emptyDraft) !== UNANSWERED,
	).length;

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
					<Icon icon="ri:questionnaire-line" width={18} className="shrink-0 text-pink-400" />
					<span className="min-w-0 flex-1 font-display text-xl leading-none text-pink-200">
						{request.confirm_title || "Agent has a question"}
					</span>
					{request.questions.length > 1 && (
						<span className="shrink-0 text-xs text-pink-300 tabular-nums">
							{answeredCount}/{request.questions.length} answered
						</span>
					)}
				</summary>

				<div className="border-t-2 border-pink-500/40 px-4 py-3.5">
					{request.confirm_description && (
						<p className="text-sm leading-relaxed text-on-surface-muted">
							{request.confirm_description}
						</p>
					)}

					<div className="mt-3 flex flex-col gap-3">
						{request.questions.map((q, index) => (
							<QuestionField
								key={q.id}
								question={q}
								draft={drafts[q.id] ?? emptyDraft}
								onChange={(patch) => setDraft(q.id, patch)}
								collapsible={request.questions.length > 1}
								defaultOpen={index === 0}
							/>
						))}
					</div>

					<div className="mt-4 flex items-center gap-2 border-t border-border pt-3">
						<Button
							size="sm"
							className="font-display text-base tracking-[0.06em]"
							icon={<Icon icon="ri:send-plane-2-line" width={15} />}
							onClick={submit}
							isLoading={answer.isPending}
						>
							Submit
						</Button>
						<Button
							size="sm"
							variant="text"
							color="danger"
							className="ml-auto font-display text-base tracking-[0.06em]"
							onClick={() => cancel.mutate(request.id)}
							isLoading={cancel.isPending}
						>
							Dismiss
						</Button>
					</div>
				</div>
			</details>
		</div>
	);
}

function QuestionField({
	question,
	draft,
	onChange,
	collapsible,
	defaultOpen,
}: {
	question: QuestionItem;
	draft: Draft;
	onChange: (patch: Partial<Draft>) => void;
	collapsible: boolean;
	defaultOpen: boolean;
}) {
	const label = question.label || question.question;
	const [open, setOpen] = useState(defaultOpen);
	const summary = answerSummary(question, draft);
	const answered = summary !== UNANSWERED;

	const body = (
		<>
			{question.description && (
				<p className="mt-1 text-xs leading-relaxed text-on-surface-muted">{question.description}</p>
			)}

			{question.type === "yes_no" && (
				<div className="mt-2.5 flex gap-2">
					<Button
						size="sm"
						variant="outlined"
						color="custom"
						colorClassName={
							draft.yes === true
								? "!border-primary-400 !bg-primary-500/20 !text-on-surface"
								: "!border-border !bg-surface-alt !text-on-surface-muted hover:!border-primary-500"
						}
						className="min-w-20 justify-center font-display text-base"
						aria-pressed={draft.yes === true}
						onClick={() => onChange({ yes: true })}
					>
						Yes
					</Button>
					<Button
						size="sm"
						variant="outlined"
						color="custom"
						colorClassName={
							draft.yes === false
								? "!border-primary-400 !bg-primary-500/20 !text-on-surface"
								: "!border-border !bg-surface-alt !text-on-surface-muted hover:!border-primary-500"
						}
						className="min-w-20 justify-center font-display text-base"
						aria-pressed={draft.yes === false}
						onClick={() => onChange({ yes: false })}
					>
						No
					</Button>
				</div>
			)}

			{question.type === "single_choice" && (
				<div className="mt-2.5 flex flex-col gap-1.5">
					{(question.choices ?? []).map((c) => {
						const checked = draft.selected[0] === c.id;
						return (
							<label
								key={c.id}
								className={`flex cursor-pointer items-start gap-2.5 border px-3 py-2 text-sm transition-colors ${
									checked
										? "border-primary-400 bg-primary-500/15 text-on-surface"
										: "border-border bg-surface-alt text-ink-2 hover:border-border-strong hover:bg-raised"
								}`}
							>
								<input
									type="radio"
									name={`q-${question.id}`}
									checked={checked}
									onChange={() => onChange({ selected: [c.id] })}
									className="mt-0.5 accent-primary-500"
								/>
								<span className="min-w-0 flex-1">
									<span className="block">{c.label}</span>
									{c.description && (
										<span className="mt-0.5 block text-xs text-on-surface-muted">
											{c.description}
										</span>
									)}
								</span>
							</label>
						);
					})}
				</div>
			)}

			{question.type === "multi_choice" && (
				<div className="mt-2.5 flex flex-col gap-1.5">
					{(question.choices ?? []).map((c) => {
						const checked = draft.selected.includes(c.id);
						return (
							<label
								key={c.id}
								className={`flex cursor-pointer items-start gap-2.5 border px-3 py-2 text-sm transition-colors ${
									checked
										? "border-primary-400 bg-primary-500/15 text-on-surface"
										: "border-border bg-surface-alt text-ink-2 hover:border-border-strong hover:bg-raised"
								}`}
							>
								<input
									type="checkbox"
									checked={checked}
									onChange={(e) =>
										onChange({
											selected: e.target.checked
												? [...draft.selected, c.id]
												: draft.selected.filter((x) => x !== c.id),
										})
									}
									className="mt-0.5 accent-primary-500"
								/>
								<span className="min-w-0 flex-1">
									<span className="block">{c.label}</span>
									{c.description && (
										<span className="mt-0.5 block text-xs text-on-surface-muted">
											{c.description}
										</span>
									)}
								</span>
							</label>
						);
					})}
				</div>
			)}

			{question.type === "free_text" && (
				<input
					type="text"
					value={draft.text}
					placeholder="Type your answer…"
					onChange={(e) => onChange({ text: e.target.value })}
					className="mt-2 w-full border-2 border-border bg-surface-alt px-3 py-2 text-sm text-on-surface outline-none placeholder:text-ghost focus:border-primary-500"
				/>
			)}
		</>
	);

	if (!collapsible) {
		return (
			<div>
				<div className="text-sm font-medium text-on-surface">{label}</div>
				{body}
			</div>
		);
	}

	return (
		<details
			open={open}
			onToggle={(e) => setOpen(e.currentTarget.open)}
			className="group border border-border bg-surface-alt"
		>
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 select-none [&::-webkit-details-marker]:hidden">
				<Icon
					icon="ri:arrow-right-s-line"
					width={16}
					className="shrink-0 text-primary-400 transition-transform group-open:rotate-90"
				/>
				<span className="min-w-0 flex-1 truncate text-sm text-on-surface">{label}</span>
				<span className={`shrink-0 text-xs ${answered ? "text-success-400" : "text-ghost"}`}>
					{summary}
				</span>
			</summary>
			<div className="border-t border-border px-3 py-3">{body}</div>
		</details>
	);
}

const UNANSWERED = "unanswered";

function answerSummary(question: QuestionItem, draft: Draft): string {
	switch (question.type) {
		case "yes_no":
			if (draft.yes === true) return "yes";
			if (draft.yes === false) return "no";
			return UNANSWERED;
		case "free_text": {
			const text = draft.text.trim();
			return text ? clamp(text, 32) : UNANSWERED;
		}
		case "single_choice": {
			const choice = question.choices?.find((c) => c.id === draft.selected[0]);
			return choice?.label ?? UNANSWERED;
		}
		case "multi_choice":
			return draft.selected.length > 0 ? `${draft.selected.length} selected` : UNANSWERED;
		default:
			return UNANSWERED;
	}
}

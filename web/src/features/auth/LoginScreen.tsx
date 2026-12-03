import {
	useEffect,
	useRef,
	useState,
	type ClipboardEvent,
	type FormEvent,
	type KeyboardEvent,
} from "react";
import { Icon } from "@iconify/react";
import { Button } from "@vishnu/ui-component/button";
import { Input } from "@vishnu/ui-component/input";
import { ApiError } from "@vishnu/api-contract/client";
import { useRequestOtp, useVerify } from "@/hooks/queries";
import { errorLabel } from "@/utils/errors";

const CODE_LENGTH = 8;
const RESEND_SECONDS = 60;

type Phase = "email" | "code";

function codeOf(error: unknown): string | undefined {
	return error instanceof ApiError ? error.code : undefined;
}

/** Title screen: email, then a one-time code. */
export function LoginScreen({ onSuccess }: { onSuccess?: () => void }) {
	const [phase, setPhase] = useState<Phase>("email");
	const [email, setEmail] = useState("");
	const [digits, setDigits] = useState<string[]>(() =>
		Array.from({ length: CODE_LENGTH }, () => ""),
	);
	const [emailError, setEmailError] = useState<string>();
	const [codeError, setCodeError] = useState<string>();
	const [banner, setBanner] = useState<string>();
	const [cooldown, setCooldown] = useState(0);
	const cells = useRef<Array<HTMLInputElement | null>>([]);

	const requestOtp = useRequestOtp();
	const verify = useVerify();

	useEffect(() => {
		if (cooldown === 0) return;
		const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
		return () => window.clearTimeout(timer);
	}, [cooldown]);

	const focusCell = (index: number) => {
		requestAnimationFrame(() => {
			const cell = cells.current[index];
			cell?.focus();
			cell?.select();
		});
	};

	const resetCode = () => {
		setDigits(Array.from({ length: CODE_LENGTH }, () => ""));
		setCodeError(undefined);
	};

	const sendCode = (target: string, goToCode: boolean) => {
		setBanner(undefined);
		requestOtp.mutate(target, {
			onSuccess: () => {
				setCooldown(RESEND_SECONDS);
				if (goToCode) {
					resetCode();
					setPhase("code");
					focusCell(0);
				}
			},
			onError: (error) => setBanner(`Couldn't send a code — ${errorLabel(error, "try again")}`),
		});
	};

	const submitEmail = (event: FormEvent) => {
		event.preventDefault();
		const value = email.trim();
		if (!value || !value.includes("@")) {
			setEmailError("Enter a valid email address.");
			return;
		}
		setEmailError(undefined);
		sendCode(value, true);
	};

	const submitCode = (event: FormEvent) => {
		event.preventDefault();
		const code = digits.join("");
		if (code.length !== CODE_LENGTH) {
			setCodeError("Enter all eight digits.");
			return;
		}
		setCodeError(undefined);
		setBanner(undefined);
		verify.mutate(
			{ email: email.trim(), code },
			{
				onSuccess: () => onSuccess?.(),
				onError: (error) => {
					switch (codeOf(error)) {
						case "invalid_code":
							setCodeError("Wrong code — double-check and try again.");
							break;
						case "code_expired":
							setCodeError("Code expired — request a new one below.");
							break;
						case "too_many_attempts":
							setCodeError(
								"Too many attempts — wait a few minutes, then try again or request a new code.",
							);
							break;
						case "invalid_email":
							setPhase("email");
							setEmailError("Enter a valid email address.");
							break;
						default:
							setBanner(errorLabel(error, "Sign-in failed — try again."));
					}
				},
			},
		);
	};

	const writeDigits = (start: number, raw: string) => {
		const incoming = raw.replace(/\D/g, "");
		if (!incoming) return;
		setDigits((current) => {
			const next = [...current];
			for (let i = 0; i < incoming.length && start + i < CODE_LENGTH; i += 1) {
				next[start + i] = incoming[i];
			}
			return next;
		});
		setCodeError(undefined);
		focusCell(Math.min(start + incoming.length, CODE_LENGTH - 1));
	};

	const onCellChange = (index: number, value: string) => {
		const digit = value.replace(/\D/g, "").slice(-1);
		if (!digit) {
			setDigits((current) => current.map((d, i) => (i === index ? "" : d)));
			return;
		}
		writeDigits(index, digit);
	};

	const onCellKeyDown = (index: number, event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "Backspace" && !digits[index] && index > 0) {
			event.preventDefault();
			setDigits((current) => current.map((d, i) => (i === index - 1 ? "" : d)));
			focusCell(index - 1);
		}
	};

	const onCellPaste = (index: number, event: ClipboardEvent<HTMLInputElement>) => {
		const pasted = event.clipboardData.getData("text").replace(/\D/g, "");
		if (!pasted) return;
		event.preventDefault();
		writeDigits(pasted.length >= CODE_LENGTH ? 0 : index, pasted);
	};

	return (
		<div className="flex min-h-dvh items-center justify-center bg-cabinet px-4 py-8">
			<div className="w-full max-w-md border-2 border-border border-t-4 border-t-primary-500 bg-surface p-6 shadow-[8px_8px_0_rgba(0,0,0,0.45)] sm:p-8">
				<div className="text-center">
					<h1 className="glow font-logo text-xl tracking-[0.25em] text-primary-400">VISHNU</h1>
					<p className="mt-3 text-sm text-on-surface-muted">
						{phase === "email"
							? "Sign in with a one-time code sent to your email."
							: "Enter the 8-digit code sent to your inbox."}
					</p>
				</div>

				{banner && (
					<div className="mt-5 flex items-start gap-2 border-2 border-danger-500/70 bg-danger-950/40 px-3 py-2.5 text-xs leading-relaxed text-danger-200">
						<Icon
							icon="ri:error-warning-line"
							width={16}
							className="mt-0.5 shrink-0 text-danger-400"
						/>
						<span>{banner}</span>
					</div>
				)}

				{phase === "email" ? (
					<form className="mt-6 flex flex-col gap-5" onSubmit={submitEmail}>
						<Input
							name="email"
							label="Email address"
							type="email"
							autoComplete="email"
							placeholder="you@example.com"
							value={email}
							onChange={(event) => setEmail(event.target.value)}
							error={emailError}
							required
							className="px-3.5! py-2.5! text-base!"
						/>
						<Button
							type="submit"
							size="lg"
							className="w-full justify-center font-display text-xl tracking-[0.15em]"
							isLoading={requestOtp.isPending}
						>
							Continue
						</Button>
					</form>
				) : (
					<form className="mt-6 flex flex-col gap-5" onSubmit={submitCode}>
						<div className="flex items-center justify-between gap-3 border border-border bg-surface-alt px-3 py-2 text-sm">
							<span className="min-w-0 truncate text-on-surface">{email}</span>
							<button
								type="button"
								className="shrink-0 text-xs text-primary-400 underline decoration-dotted underline-offset-2 hover:text-primary-300"
								onClick={() => {
									setPhase("email");
									setBanner(undefined);
									setCodeError(undefined);
								}}
							>
								Change
							</button>
						</div>

						<div>
							<div className="eyebrow mb-2">Verification code</div>
							<div className="flex justify-between gap-2">
								{digits.map((digit, index) => (
									<input
										key={index}
										ref={(element) => {
											cells.current[index] = element;
										}}
										inputMode="numeric"
										autoComplete={index === 0 ? "one-time-code" : "off"}
										maxLength={1}
										value={digit}
										onChange={(event) => onCellChange(index, event.target.value)}
										onKeyDown={(event) => onCellKeyDown(index, event)}
										onPaste={(event) => onCellPaste(index, event)}
										aria-label={`Code digit ${index + 1}`}
										className="h-14 w-full min-w-0 border-2 border-border bg-surface-alt text-center font-display text-3xl text-on-surface tabular-nums outline-none transition-colors focus:border-primary-400 focus:bg-raised"
									/>
								))}
							</div>
							{codeError && <p className="mt-2 text-xs text-danger-400">{codeError}</p>}
						</div>

						<Button
							type="submit"
							size="lg"
							className="w-full justify-center font-display text-xl tracking-[0.15em]"
							isLoading={verify.isPending}
							disabled={digits.join("").length !== CODE_LENGTH}
						>
							Sign in
						</Button>

						<div className="text-center">
							<button
								type="button"
								className="text-xs text-on-surface-muted hover:text-primary-400 disabled:cursor-not-allowed disabled:opacity-50"
								disabled={cooldown > 0 || requestOtp.isPending}
								onClick={() => sendCode(email.trim(), false)}
							>
								{cooldown > 0 ? `Resend code in ${cooldown}s` : "Didn't receive a code? Resend"}
							</button>
						</div>
					</form>
				)}
			</div>
		</div>
	);
}

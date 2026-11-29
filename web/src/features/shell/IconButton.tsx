import type { ButtonHTMLAttributes } from "react";
import { Icon } from "@iconify/react";

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
	icon: string;
	/** Accessible name; doubles as the hover title. */
	label: string;
	size?: number;
	tone?: "default" | "danger";
	active?: boolean;
}

/** Square chrome button: icon only, labelled for screen readers and on hover. */
export function IconButton({
	icon,
	label,
	size = 18,
	tone = "default",
	active = false,
	className = "",
	type = "button",
	...rest
}: IconButtonProps) {
	const toneClass =
		tone === "danger"
			? "hover:bg-danger-950/60 hover:text-danger-400"
			: active
				? "bg-primary-500/15 text-primary-400"
				: "hover:bg-raised hover:text-primary-400";
	return (
		<button
			type={type}
			aria-label={label}
			title={label}
			className={`inline-flex size-9 shrink-0 items-center justify-center text-on-surface-muted transition-colors disabled:opacity-40 ${toneClass} ${className}`}
			{...rest}
		>
			<Icon icon={icon} width={size} />
		</button>
	);
}

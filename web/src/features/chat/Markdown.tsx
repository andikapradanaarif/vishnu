import { memo } from "react";
import { CatchBoundary } from "@tanstack/react-router";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const MAX_MARKDOWN_LENGTH = 64 * 1024;
const remarkPlugins = [remarkGfm];

/** Assistant text rendering — markdown without raw-HTML passthrough. */
export const Markdown = memo(function Markdown({ children }: { children: string }) {
	const plainText = () => <div className="whitespace-pre-wrap">{children}</div>;
	return (
		<div className="md">
			{children.length > MAX_MARKDOWN_LENGTH ? (
				plainText()
			) : (
				<CatchBoundary getResetKey={() => children} errorComponent={plainText}>
					<ReactMarkdown remarkPlugins={remarkPlugins}>{children}</ReactMarkdown>
				</CatchBoundary>
			)}
		</div>
	);
});

import { buildPath, type ApiClient } from "../client";
import { v1WorkspaceLspDiagnosticCounts, v1WorkspaceLsps } from "../paths";
import type { LSPClientInfo, LSPDiagnosticCounts } from "../types";

/**
 * SDK client for the `/workspaces/{id}/lsps` endpoints — language server
 * state and aggregated diagnostics (v0.104-fork-275+ for the counts).
 */
export class LspClient {
	private readonly api: ApiClient;

	constructor(api: ApiClient) {
		this.api = api;
	}

	/** GET `/workspaces/{id}/lsps` — LSP client infos keyed by client name. */
	list(workspaceId: string): Promise<Record<string, LSPClientInfo>> {
		return this.api.get<Record<string, LSPClientInfo>>(
			buildPath(v1WorkspaceLsps, { id: workspaceId }),
		);
	}

	/**
	 * GET `/workspaces/{id}/lsps/{lsp}/diagnostic-counts` — severity totals
	 * across the files one LSP client tracks (v0.104-fork-275+).
	 */
	diagnosticCounts(workspaceId: string, lsp: string): Promise<LSPDiagnosticCounts> {
		return this.api.get<LSPDiagnosticCounts>(
			buildPath(v1WorkspaceLspDiagnosticCounts, { id: workspaceId, lsp }),
		);
	}
}

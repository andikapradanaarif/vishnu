import { ApiClient } from "@vishnu/api-contract/client";
import { projectBaseUrl } from "@vishnu/api-contract/paths";
import { AgentClient } from "@vishnu/api-contract/agent";
import { AuthClient } from "@vishnu/api-contract/auth";
import { ConfigClient } from "@vishnu/api-contract/config";
import { EventsClient } from "@vishnu/api-contract/events";
import { PermissionsClient } from "@vishnu/api-contract/permissions";
import { ProjectsClient } from "@vishnu/api-contract/projects";
import { QuestionsClient } from "@vishnu/api-contract/questions";
import { ServerClient } from "@vishnu/api-contract/server";
import { SessionsClient } from "@vishnu/api-contract/sessions";
import { SkillsClient } from "@vishnu/api-contract/skills";
import { UsersClient } from "@vishnu/api-contract/users";
import { WorkspacesClient } from "@vishnu/api-contract/workspaces";
import { clientId } from "./clientId";

/**
 * Every request is same-origin and the session lives in an HttpOnly
 * cookie, so the client has to opt into sending credentials explicitly.
 * `same-origin` would do the same today; declaring `include` keeps the
 * dev proxy and a future cross-origin deployment working.
 */
const fetchWithCredentials: typeof fetch = (input, init) =>
	fetch(input, { ...init, credentials: "include" });

/** Control-plane API — auth, projects, users. No `client_id`. */
export const controlClient = new ApiClient({
	baseUrl: "/api",
	fetch: fetchWithCredentials,
});

export const authClient = new AuthClient(controlClient);
export const projectsClient = new ProjectsClient(controlClient);
export const usersClient = new UsersClient(controlClient);

/**
 * The selected project's crush server is mounted at `/p/{pid}/v1`.
 * `client_id` rides on every crush request so the server can scope
 * permission/question delivery to this tab. Clients are cached per
 * project and passed through hooks rather than rebound globally —
 * asynchronous route loading must never be able to point one project's
 * UI at another project's upstream.
 */
export interface CrushClients {
	workspacesClient: WorkspacesClient;
	sessionsClient: SessionsClient;
	agentClient: AgentClient;
	configClient: ConfigClient;
	permissionsClient: PermissionsClient;
	questionsClient: QuestionsClient;
	skillsClient: SkillsClient;
	eventsClient: EventsClient;
	serverClient: ServerClient;
}

const crushClientsByProject = new Map<string, CrushClients>();

export function crushClients(pid: string): CrushClients {
	const cached = crushClientsByProject.get(pid);
	if (cached) return cached;

	const api = new ApiClient({
		baseUrl: projectBaseUrl(pid),
		defaultQuery: { client_id: clientId() },
		fetch: fetchWithCredentials,
	});
	const clients: CrushClients = {
		workspacesClient: new WorkspacesClient(api),
		sessionsClient: new SessionsClient(api),
		agentClient: new AgentClient(api),
		configClient: new ConfigClient(api),
		permissionsClient: new PermissionsClient(api),
		questionsClient: new QuestionsClient(api),
		skillsClient: new SkillsClient(api),
		eventsClient: new EventsClient(api),
		serverClient: new ServerClient(api),
	};
	crushClientsByProject.set(pid, clients);
	return clients;
}

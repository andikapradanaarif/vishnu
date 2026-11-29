import { useParams } from "@tanstack/react-router";
import { crushClients, type CrushClients } from "@/services/api";

/**
 * Resolve the crush SDK clients for the project route currently being
 * rendered. Keeping clients project-scoped prevents loader/preload races
 * from mutating one global binding while another project is on screen.
 */
export function useCrushClients(): CrushClients {
	const params = useParams({ strict: false }) as { projectId?: string };
	if (!params.projectId) {
		throw new Error("crush clients require a project route");
	}
	return crushClients(params.projectId);
}

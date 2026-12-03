// Package usecase holds the registry's business logic: validating an
// add-project request, reserving its port and directory, and merging the
// persisted lifecycle status with the process manager's runtime state.
package usecase

import (
	"context"
	"errors"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/andikapradanaarif/vishnu/internal/domain"
	"github.com/andikapradanaarif/vishnu/internal/dto"
	"github.com/andikapradanaarif/vishnu/internal/errs"
	"github.com/andikapradanaarif/vishnu/internal/service/cloner"
	"github.com/andikapradanaarif/vishnu/internal/service/process"
)

type ProcessManager interface {
	Ensure(ctx context.Context, project domain.Project) (string, error)
	Stop(ctx context.Context, id string) error
	LiveStatus(id string) process.Status
	AllocPort(reserved []int) (int, error)
}

type Cloner interface {
	CheckAccess(ctx context.Context, url string) error
	Clone(ctx context.Context, url, destDir string, onDone func(error)) error
	AllocDir(slug string) (string, error)
	RemoveCloneDir(destDir string) error
}

type Workspaces interface {
	EnsureWorkspace(ctx context.Context, upstream, path string, create bool) (string, error)
	EnsureAgent(ctx context.Context, upstream, workspaceID string) error
	SetPermissionSkip(ctx context.Context, upstream, workspaceID string, skip bool) error
	SetMainAgent(ctx context.Context, upstream, workspaceID, agent string) error
}

type ProjectUsecase struct {
	projects        domain.ProjectRepository
	proc            ProcessManager
	cloner          Cloner
	workspaces      Workspaces
	lifecycleCtx    context.Context
	lifecycleCancel context.CancelFunc
}

func NewProjectUsecase(
	projects domain.ProjectRepository,
	proc ProcessManager,
	cloner Cloner,
	workspaces Workspaces,
) *ProjectUsecase {
	lifecycleCtx, lifecycleCancel := context.WithCancel(context.Background())
	return &ProjectUsecase{
		projects:        projects,
		proc:            proc,
		cloner:          cloner,
		workspaces:      workspaces,
		lifecycleCtx:    lifecycleCtx,
		lifecycleCancel: lifecycleCancel,
	}
}

// Shutdown stops long-running registry work that deliberately outlives
// individual requests. In particular an in-flight git clone must not
// finish orphaned after the row has been reconciled as interrupted.
func (u *ProjectUsecase) Shutdown() {
	u.lifecycleCancel()
}

type CreateResult struct {
	Project dto.ProjectResponse
	Cloning bool
}

func (u *ProjectUsecase) Create(ctx context.Context, req dto.CreateProjectRequest) (CreateResult, error) {
	repo := strings.TrimSpace(req.RepoURL) != ""
	path := strings.TrimSpace(req.Path) != ""
	upstream := strings.TrimSpace(req.Upstream) != ""

	switch {
	case repo && !path && !upstream:
		return u.createClone(ctx, req)
	case !repo && path && !upstream:
		return u.createLink(ctx, req)
	case !repo && upstream:
		// An external project may additionally pin a workspace path — the
		// only way to pick a project unambiguously on a multi-workspace
		// server.
		return u.createExternal(ctx, req)
	default:
		return CreateResult{}, errs.ErrInvalidProject
	}
}

func (u *ProjectUsecase) List(ctx context.Context) ([]dto.ProjectResponse, error) {
	projects, err := u.projects.List(ctx)
	if err != nil {
		return nil, err
	}

	out := make([]dto.ProjectResponse, 0, len(projects))
	for _, project := range projects {
		out = append(out, u.response(ctx, project))
	}
	return out, nil
}

func (u *ProjectUsecase) Delete(ctx context.Context, id string) error {
	project, err := u.projects.GetByID(ctx, id)
	if err != nil {
		return err
	}

	if project.Mode == domain.ProjectModeManaged {
		if err := u.proc.Stop(ctx, id); err != nil {
			slog.Warn("Failed to stop the project's crush server", "project", id, "error", err)
		}
	}
	return u.projects.SoftDelete(ctx, id)
}

func (u *ProjectUsecase) EnsureWorkspace(ctx context.Context, id string) (dto.WorkspaceResponse, error) {
	project, err := u.projects.GetByID(ctx, id)
	if err != nil {
		return dto.WorkspaceResponse{}, err
	}

	upstream, err := u.proc.Ensure(ctx, *project)
	if err != nil {
		return dto.WorkspaceResponse{}, err
	}

	var path string
	if project.Path != nil {
		path = *project.Path
	}

	// The ensure work warms shared process state — a dropped client
	// (Cloudflare's ~100s edge timeout, a closed tab) that cancels it
	// mid-init aborts the init and the next caller pays it again.
	workspaceID, err := u.workspaces.EnsureWorkspace(context.WithoutCancel(ctx), upstream, path, project.Mode == domain.ProjectModeManaged)
	if err != nil {
		return dto.WorkspaceResponse{}, err
	}

	if err := u.workspaces.EnsureAgent(ctx, upstream, workspaceID); err != nil {
		return dto.WorkspaceResponse{}, err
	}

	// Crush keeps the workspace-level auto-approve flag in memory, and it
	// tears a workspace down (then the whole server) once the last client
	// detaches — a closed tab. Replaying the persisted default here is
	// what makes the setting survive leaving and coming back.
	if err := u.applyPermissionSkip(ctx, *project, upstream, workspaceID); err != nil {
		return dto.WorkspaceResponse{}, err
	}
	// Same story for the agent: crush's coordinator starts every child on
	// the coder default and keeps the choice in memory, so replay it too.
	// A rejected replay must not fail the ensure: the workspace still runs
	// on the engine default, and bricking the project over a stale or
	// invalid preference is far worse than falling back to coder.
	if err := u.applyAgent(ctx, *project, upstream, workspaceID); err != nil {
		slog.Warn("Failed to replay the project's agent — workspace stays on the engine default",
			"project", project.ID, "agent", project.Agent, "error", err)
	}

	return dto.WorkspaceResponse{
		WorkspaceID: workspaceID,
		Upstream:    upstream,
		Status:      string(process.StatusUp),
	}, nil
}

// SetAgent stores the project's main agent and switches the live crush
// workspace when one is running. When the workspace is reachable the push
// happens BEFORE the row write: crush rejects an unknown agent, and
// persisting that value would poison every future EnsureWorkspace replay.
// An unreachable child cannot validate anything, so the row is still
// written — it is the source of truth and the next ensure replays it —
// but a live rejection means the agent does not exist there and the
// write is refused.
func (u *ProjectUsecase) SetAgent(ctx context.Context, id string, agent string) (dto.ProjectResponse, error) {
	agent = strings.TrimSpace(agent)
	if agent == "" {
		return dto.ProjectResponse{}, errs.ErrInvalidProject
	}

	project, err := u.projects.GetByID(ctx, id)
	if err != nil {
		return dto.ProjectResponse{}, err
	}

	upstream, workspaceID, liveErr := u.liveWorkspace(ctx, *project)
	if liveErr == nil {
		if err := u.workspaces.SetMainAgent(ctx, upstream, workspaceID, agent); err != nil {
			return dto.ProjectResponse{}, err
		}
	}

	if err := u.projects.SetAgent(ctx, id, agent); err != nil {
		return dto.ProjectResponse{}, err
	}
	project.Agent = agent

	if liveErr != nil {
		slog.Warn("Stored the agent without validating against crush", "project", id, "error", liveErr)
	}
	return u.response(ctx, *project), nil
}

// SetPermissionSkip stores the project's workspace-level auto-approve
// default and pushes it to the live crush server when one is running.
// The live push is best-effort: the row is the source of truth and the
// next EnsureWorkspace replays it, so a child that is down (or mid
// restart) must not fail the write.
func (u *ProjectUsecase) SetPermissionSkip(ctx context.Context, id string, skip bool) (dto.ProjectResponse, error) {
	project, err := u.projects.GetByID(ctx, id)
	if err != nil {
		return dto.ProjectResponse{}, err
	}

	if err := u.projects.SetPermissionSkip(ctx, id, skip); err != nil {
		return dto.ProjectResponse{}, err
	}
	project.PermissionSkip = skip

	upstream, workspaceID, err := u.liveWorkspace(ctx, *project)
	if err != nil {
		slog.Warn("Stored the permission skip without reaching crush",
			"project", id, "error", err)
		return u.response(ctx, *project), nil
	}
	if err := u.workspaces.SetPermissionSkip(ctx, upstream, workspaceID, skip); err != nil {
		slog.Warn("Stored the permission skip without reaching crush",
			"project", id, "error", err)
	}
	return u.response(ctx, *project), nil
}

// applyPermissionSkip replays the persisted default onto a workspace
// vishnu just ensured. Since the v0.104-fork-275 crush update a workspace
// created without an explicit mode inherits the repo's configured
// options.default_mode, so "off" can no longer be assumed to mean a fresh
// workspace is already at normal. Managed servers belong to vishnu — the
// row is their whole truth, replayed in both directions. External
// upstreams stay opt-in: the user owns that server and may have configured
// a default mode deliberately, so only an explicit true is pushed there.
func (u *ProjectUsecase) applyPermissionSkip(
	ctx context.Context,
	project domain.Project,
	upstream, workspaceID string,
) error {
	if project.Mode == domain.ProjectModeManaged {
		return u.workspaces.SetPermissionSkip(ctx, upstream, workspaceID, project.PermissionSkip)
	}
	if !project.PermissionSkip {
		return nil
	}
	return u.workspaces.SetPermissionSkip(ctx, upstream, workspaceID, true)
}

// applyAgent replays the persisted main agent onto a workspace vishnu just
// ensured. A project still on the engine default needs no call — that is
// what a fresh coordinator already starts on — and skipping it keeps
// external upstreams untouched.
func (u *ProjectUsecase) applyAgent(
	ctx context.Context,
	project domain.Project,
	upstream, workspaceID string,
) error {
	if project.Agent == "" || project.Agent == domain.ProjectDefaultAgent {
		return nil
	}
	return u.workspaces.SetMainAgent(ctx, upstream, workspaceID, project.Agent)
}

// liveWorkspace resolves the upstream and workspace id of a project whose
// crush server is already running, without spawning one just to push a
// setting — a read of the registry must not boot a project.
func (u *ProjectUsecase) liveWorkspace(ctx context.Context, project domain.Project) (upstream, workspaceID string, err error) {
	if project.Mode == domain.ProjectModeExternal {
		if project.Upstream == nil || *project.Upstream == "" {
			return "", "", process.ErrNotConfigured
		}
		upstream = *project.Upstream
	} else {
		if u.proc.LiveStatus(project.ID) != process.StatusUp {
			return "", "", process.ErrUnreachable
		}
		upstream, err = u.proc.Ensure(ctx, project)
		if err != nil {
			return "", "", err
		}
	}

	var path string
	if project.Path != nil {
		path = *project.Path
	}
	workspaceID, err = u.workspaces.EnsureWorkspace(ctx, upstream, path, project.Mode == domain.ProjectModeManaged)
	if err != nil {
		return "", "", err
	}
	return upstream, workspaceID, nil
}

// ReconcileInterruptedClones closes rows whose clone callback died with
// the previous API process. The clone cannot be resumed or completed
// retroactively with certainty, so make the row explicitly retryable,
// then remove the clone-owned destination so a re-add does not silently
// allocate a "-1" sibling beside a partial orphan.
func (u *ProjectUsecase) ReconcileInterruptedClones(ctx context.Context) error {
	projects, err := u.projects.List(ctx)
	if err != nil {
		return err
	}
	for _, project := range projects {
		if project.Status == domain.ProjectStatusCloning {
			if err := u.projects.SetStatus(ctx, project.ID, domain.ProjectStatusError, "clone interrupted by an api restart — delete and re-add the project"); err != nil {
				return err
			}
		}
		// Clone failure normally removes the destination already. Sweeping
		// error rows too closes the gap left by an interrupted cleanup or
		// an orphan that managed to recreate its destination after exit.
		if project.Status != domain.ProjectStatusCloning && project.Status != domain.ProjectStatusError {
			continue
		}
		if project.Path != nil && project.RepoURL != nil {
			if err := u.cloner.RemoveCloneDir(*project.Path); err != nil {
				slog.Warn("Failed to remove an interrupted clone directory", "project", project.ID, "path", *project.Path, "error", err)
			}
		}
	}
	return nil
}

func (u *ProjectUsecase) createClone(ctx context.Context, req dto.CreateProjectRequest) (CreateResult, error) {
	normalized, slug, err := cloner.NormalizeRepoURL(req.RepoURL)
	if err != nil {
		return CreateResult{}, err
	}

	if err := u.cloner.CheckAccess(ctx, normalized); err != nil {
		return CreateResult{}, err
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = slug
	}

	dir, err := u.cloner.AllocDir(slug)
	if err != nil {
		return CreateResult{}, err
	}

	project := domain.Project{
		Name:    name,
		Path:    &dir,
		Mode:    domain.ProjectModeManaged,
		RepoURL: &normalized,
		Status:  domain.ProjectStatusCloning,
	}
	if err := u.createManaged(ctx, &project); err != nil {
		_ = os.Remove(dir)
		return CreateResult{}, err
	}

	// The clone outlives the request that started it, so its result is
	// written with a context of its own.
	cloneCtx, cancel := context.WithCancel(u.lifecycleCtx)
	if err := u.cloner.Clone(cloneCtx, normalized, dir, func(err error) {
		defer cancel()

		status, message := domain.ProjectStatusReady, ""
		if err != nil {
			status, message = domain.ProjectStatusError, err.Error()
		}
		if setErr := u.projects.SetStatus(context.Background(), project.ID, status, message); setErr != nil {
			slog.Error("Failed to record the clone result", "project", project.ID, "error", setErr)
		}
	}); err != nil {
		cancel()
		return CreateResult{}, err
	}

	return CreateResult{Project: u.response(ctx, project), Cloning: true}, nil
}

func (u *ProjectUsecase) createLink(ctx context.Context, req dto.CreateProjectRequest) (CreateResult, error) {
	path := strings.TrimSpace(req.Path)

	info, err := os.Stat(path)
	if err != nil || !info.IsDir() {
		return CreateResult{}, errs.ErrInvalidPath
	}

	absolute, err := filepath.Abs(path)
	if err != nil {
		return CreateResult{}, errs.ErrInvalidPath
	}
	resolved, err := filepath.EvalSymlinks(absolute)
	if err != nil {
		return CreateResult{}, errs.ErrInvalidPath
	}
	absolute = resolved

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = filepath.Base(absolute)
	}

	project := domain.Project{
		Name:   name,
		Path:   &absolute,
		Mode:   domain.ProjectModeManaged,
		Status: domain.ProjectStatusReady,
	}
	if err := u.createManaged(ctx, &project); err != nil {
		return CreateResult{}, err
	}

	return CreateResult{Project: u.response(ctx, project)}, nil
}

func (u *ProjectUsecase) createExternal(ctx context.Context, req dto.CreateProjectRequest) (CreateResult, error) {
	upstream := strings.TrimSpace(req.Upstream)

	parsed, err := url.Parse(upstream)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return CreateResult{}, errs.ErrInvalidUpstream
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = parsed.Host
	}

	project := domain.Project{
		Name:     name,
		Mode:     domain.ProjectModeExternal,
		Upstream: &upstream,
		Status:   domain.ProjectStatusReady,
	}

	// An optional workspace path pins which of the server's workspaces is
	// this project. It cannot be statted or canonicalized here — it lives
	// on the external server — so it is matched verbatim against the
	// workspace paths the server reports. Without it the project only
	// resolves on a single-workspace server.
	if path := strings.TrimSpace(req.Path); path != "" {
		if !strings.HasPrefix(path, "/") {
			return CreateResult{}, errs.ErrInvalidPath
		}
		project.Path = &path
	}

	if err := u.projects.Create(ctx, &project); err != nil {
		return CreateResult{}, err
	}

	return CreateResult{Project: u.response(ctx, project)}, nil
}

func (u *ProjectUsecase) response(ctx context.Context, project domain.Project) dto.ProjectResponse {
	response := dto.ProjectResponse{
		ID:             project.ID,
		Name:           project.Name,
		Mode:           string(project.Mode),
		Status:         u.effectiveStatus(ctx, project),
		PermissionSkip: project.PermissionSkip,
		Agent:          project.Agent,
	}
	if project.Path != nil {
		response.Path = *project.Path
	}
	if project.RepoURL != nil {
		response.RepoURL = *project.RepoURL
	}
	if project.Upstream != nil {
		response.Upstream = *project.Upstream
	}
	if project.Port != nil {
		response.Port = *project.Port
	}
	if project.Error != nil {
		response.Error = *project.Error
	}
	return response
}

// effectiveStatus merges the persisted lifecycle with the process manager's
// runtime view. A ready project reports what the manager observes: `up` when
// the upstream answers a health check, `down` for an unreachable external
// server or a managed one that has not spawned yet.
func (u *ProjectUsecase) effectiveStatus(ctx context.Context, project domain.Project) string {
	if project.Status != domain.ProjectStatusReady {
		return string(project.Status)
	}
	// External upstreams have no child process to inspect. Ensure is
	// side-effect free for them — it records the registry upstream in the
	// manager and probes it — so use its verdict directly instead of
	// paying for a second probe through LiveStatus.
	if project.Mode == domain.ProjectModeExternal {
		upstream, err := u.proc.Ensure(ctx, project)
		if err == nil && upstream != "" {
			return string(process.StatusUp)
		}
		return string(process.StatusDown)
	}
	return string(u.proc.LiveStatus(project.ID))
}

// reservedPorts lists the ports the registry already claims. A project whose
// crush has not spawned yet owns a port that nothing is listening on, so the
// process manager cannot discover it by probing alone.
func (u *ProjectUsecase) reservedPorts(ctx context.Context) ([]int, error) {
	projects, err := u.projects.List(ctx)
	if err != nil {
		return nil, err
	}

	ports := make([]int, 0, len(projects))
	for _, project := range projects {
		if project.Port != nil {
			ports = append(ports, *project.Port)
		}
	}
	return ports, nil
}

const portAllocationAttempts = 5

// createManaged inserts a managed project, re-allocating its port when a
// concurrent create claimed the same one first. The unique index on
// projects.port is the authority here; the registry snapshot can be stale by
// the time the row lands.
func (u *ProjectUsecase) createManaged(ctx context.Context, project *domain.Project) error {
	var last error
	for attempt := 0; attempt < portAllocationAttempts; attempt++ {
		reserved, err := u.reservedPorts(ctx)
		if err != nil {
			return err
		}
		port, err := u.proc.AllocPort(reserved)
		if err != nil {
			return err
		}
		project.Port = &port

		last = u.projects.Create(ctx, project)
		if last == nil {
			return nil
		}
		if !errors.Is(last, errs.ErrPortConflict) {
			return last
		}
	}
	return last
}

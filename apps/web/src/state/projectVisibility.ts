import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

export function projectDisplayFilter(
  projects: ReadonlyArray<EnvironmentProject>,
  localEnvironmentId: EnvironmentId | null,
  matchingEnvironmentId: string | undefined,
) {
  if (!matchingEnvironmentId || matchingEnvironmentId === localEnvironmentId) {
    return { allowsProject: () => true, allowsThreadProject: () => true };
  }

  const localTitles = new Set(
    projects
      .filter(
        (project) =>
          project.environmentId === localEnvironmentId && !project.isScratch && !project.archivedAt,
      )
      .map((project) => project.title),
  );
  const allowsProject = (environmentId: EnvironmentId, title: string) =>
    environmentId !== matchingEnvironmentId || localTitles.has(title);
  const matchingProjectIds = new Set(
    projects
      .filter(
        (project) =>
          project.environmentId === matchingEnvironmentId &&
          allowsProject(project.environmentId, project.title),
      )
      .map((project) => project.id),
  );

  return {
    allowsProject,
    allowsThreadProject: (environmentId: EnvironmentId, projectId: ProjectId) =>
      environmentId !== matchingEnvironmentId || matchingProjectIds.has(projectId),
  };
}

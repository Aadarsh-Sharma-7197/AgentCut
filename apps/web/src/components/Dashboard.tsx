import React from "react";
import type { Project } from "@agentcut/shared";
import { ProjectCard } from "./ProjectCard";
import { FilmRibbon } from "./FilmRibbon";

interface DashboardProps {
  projects: Project[];
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onNewProject: () => void;
  onOpenProject: (id: string) => void;
  onRename: (id: string, name: string) => Promise<void>;
  onDeleteProject: (project: Project) => void;
}

export const Dashboard: React.FC<DashboardProps> = ({
  projects,
  isLoading,
  error,
  onRetry,
  onNewProject,
  onOpenProject,
  onRename,
  onDeleteProject
}) => {
  return (
    <div>
      <div className="studio-intro">
        <div>
          <h1 className="section-title">Your projects</h1>
        <button className="btn btn-primary" onClick={onNewProject}>
          + New project
        </button>
        </div>
        <div className="studio-ribbon" aria-hidden="true"><FilmRibbon /></div>
      </div>

      {error && (
        <div className="error-banner">
          <div className="error-content">
            <span role="alert" title={error}>Your projects couldn’t load. Check your connection and try again.</span>
          </div>
          <button className="btn btn-secondary" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="loading-container">
          <div className="spinner"></div>
          <p>Loading projects...</p>
        </div>
      ) : projects.length === 0 && !error ? (
        <div className="empty-state">
          <h3 className="empty-title">No projects yet</h3>
          <p className="empty-desc">
            Create a project to import footage and start your first edit.
          </p>
        </div>
      ) : (
        <div className="project-grid">
          {projects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              onOpen={onOpenProject}
              onRename={onRename}
              onDelete={onDeleteProject}
            />
          ))}
        </div>
      )}
    </div>
  );
};


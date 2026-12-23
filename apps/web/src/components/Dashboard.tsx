import React from "react";
import type { Project } from "@agentcut/shared";
import { ProjectCard } from "./ProjectCard";
import { StudioComposer } from "./StudioComposer";
import { ArrowUpDown, Clapperboard, Plus, Search } from "lucide-react";
import { Button, Input } from "./ui/controls";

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
  const [query,setQuery]=React.useState("");
  const [order,setOrder]=React.useState("recent");
  const visible=React.useMemo(()=>projects.filter(p=>p.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a,b)=>order==="name"?a.name.localeCompare(b.name):Date.parse(b.updatedAt)-Date.parse(a.updatedAt)),[projects,query,order]);
  return (
    <div>
      <StudioComposer
        onProjectCreatedAndReady={onOpenProject}
        onManualProjectClick={onNewProject}
      />
      <div className="studio-intro studio-library-head">
        <div>
          <h2 className="section-title" style={{ fontSize: "clamp(1.6rem,2.6vw,2.2rem)", marginBottom: 0 }}>Recent projects</h2>
        </div>
        <Button variant="outline" onClick={onNewProject}><Plus size={17}/>New project</Button>
      </div>
      {projects.length>0 && <div className="library-toolbar">
        <label className="library-search"><Search size={16}/><Input type="search" aria-label="Search projects" placeholder="Search projects…" value={query} onChange={e=>setQuery(e.target.value)}/></label>
        <label className="library-sort"><ArrowUpDown size={14}/><select aria-label="Sort projects" value={order} onChange={e=>setOrder(e.target.value)}>
          <option value="recent">Recently edited</option><option value="name">Project name</option></select></label>
      </div>}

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
          <Clapperboard size={32} aria-hidden="true"/>
          <h3 className="empty-title">No projects yet</h3>
          <p className="empty-desc">
            Create a project to import footage and start your first edit.
          </p>
        </div>
      ) : (
        <div className="project-grid">
          {!visible.length && !!query && <p role="status">No projects match “{query}”.</p>}
          {visible.map((project) => (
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


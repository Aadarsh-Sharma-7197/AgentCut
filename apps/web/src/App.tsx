import { useState, useEffect, useCallback, useRef } from "react";
import type { Project } from "@agentcut/shared";
import {
  fetchProjects,
  fetchProjectById,
  renameProjectApi,
  createProjectApi,
  deleteProjectApi
} from "./api/projects";
import { Header } from "./components/Header";
import { Dashboard } from "./components/Dashboard";
import { ProjectWorkspace } from "./components/ProjectWorkspace";
import { CreateProjectModal } from "./components/CreateProjectModal";
import { DeleteConfirmModal } from "./components/DeleteConfirmModal";
import { LandingPage } from "./components/LandingPage";

import { AccountPage, studioDestination, type Account } from "./components/AccountPage";

export function App() {
  const [user,setUser] = useState<Account | null>(null);
  const [ready,setReady] = useState(false);
  const [error,setError] = useState(false);
  const path = location.pathname.replace(/\/$/,"") || "/";
  useEffect(() => {
    let active = true;
    const check = async () => {
      try {
        const response = await fetch("/api/auth/session",{cache:"no-store"});
        if (!response.ok) throw new Error();
        const {data} = await response.json();
        if (!active) return;
        if (path === "/studio" && !data) { location.replace("/signin" + location.hash); return; }
        if ((path === "/signup" || path === "/signin") && data) { location.replace(studioDestination()); return; }
        setUser(data); setReady(true); setError(false);
      } catch { if (active) setError(true); }
    };
    void check();
    window.addEventListener("pageshow",check);
    window.addEventListener("focus",check);
    return () => { active=false; window.removeEventListener("focus",check); window.removeEventListener("pageshow",check); };
  },[path]);
  if (path === "/") return <LandingPage signedIn={!!user}/>;
  if (path === "/signin" || path === "/signup") return <AccountPage signup={path === "/signup"}/>;
  if (path !== "/studio") return <main className="account-panel"><h1>Page not found</h1><a href="/">AgentCut home</a></main>;
  if (error || !ready || !user) return <main className="account-panel" role="status">{error ? <><p>Your studio could not connect.</p><button onClick={()=>location.reload()}>Try again</button></> : "Opening your studio�"}</main>;
  return <Studio key={user.id} user={user}/>;
}

function Studio({user}: {user: Account}) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedProject, setSelectedProject] = useState<Project | null>(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState<boolean>(false);
  const [projectToDelete, setProjectToDelete] = useState<Project | null>(null);

  const loadProjects = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await fetchProjects();
      setProjects(data);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to load projects.";
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const navigation = useRef(0);
  const readProjectLocation = useCallback(async () => {
    const generation = ++navigation.current;
    const id = new URLSearchParams(window.location.hash.slice(1)).get("project");
    if (!id) {
      setSelectedProject(null);
      return;
    }
    try {
      setIsLoading(true);
      const project = await fetchProjectById(id);
      if (generation === navigation.current) setSelectedProject(project);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to open project.";
      if (generation === navigation.current) { setError(msg); setSelectedProject(null); }
    } finally {
      if (generation === navigation.current) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void readProjectLocation();
    window.addEventListener("hashchange", readProjectLocation);
    return () => window.removeEventListener("hashchange", readProjectLocation);
  }, [readProjectLocation]);

  const handleOpenProject = (id: string) => { window.location.hash = new URLSearchParams({ project: id }).toString(); };
  const showProjects = () => { window.location.hash = ""; };

  const handleCreateProject = async (name: string) => {
    const project = await createProjectApi(name);
    await loadProjects();
    handleOpenProject(project.id);
  };

  const handleDeleteProject = async (id: string) => {
    await deleteProjectApi(id);
    if (selectedProject?.id === id) {
      setSelectedProject(null);
    }
    await loadProjects();
  };

  return (
    <div className="app-container">
      <Header onHomeClick={showProjects} name={user.name} />

      <main className="main-content">
        {selectedProject ? (
          <ProjectWorkspace
            key={selectedProject.id} project={selectedProject}
            onBack={showProjects}
          />
        ) : (
          <Dashboard
            projects={projects}
            isLoading={isLoading}
            error={error}
            onRetry={loadProjects}
            onNewProject={() => setIsCreateModalOpen(true)}
            onOpenProject={(id) => { void loadProjects(); handleOpenProject(id); }}
            onRename={async (id, name) => {
              const updated = await renameProjectApi(id, name);
              setProjects(items => [updated, ...items.filter(item => item.id !== id)]);
            }}
            onDeleteProject={(proj) => setProjectToDelete(proj)}
          />
        )}
      </main>

      <CreateProjectModal
        isOpen={isCreateModalOpen}
        onClose={() => setIsCreateModalOpen(false)}
        onSubmit={handleCreateProject}
      />

      <DeleteConfirmModal
        project={projectToDelete}
        onClose={() => setProjectToDelete(null)}
        onConfirm={handleDeleteProject}
      />
    </div>
  );
}

export default App;

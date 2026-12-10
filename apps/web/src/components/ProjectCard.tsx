import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import type { Project } from "@agentcut/shared";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { ArrowUpRight, Ellipsis, Pencil, Trash2, Play } from "lucide-react";
import { Button } from "./ui/controls";

interface ProjectCardProps {
  project: Project;
  onOpen: (id: string) => void;
  onDelete: (project: Project) => void;
  onRename: (id: string, name: string) => Promise<void>;
}

const palettes = [["#c0d9a5","#344c3e"],["#eba58e","#633d53"],["#a6ccde","#314969"],["#cbb6df","#514267"],["#e8c187","#66523b"]];
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });

export function ProjectCard({ project, onOpen, onDelete, onRename }: ProjectCardProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(project.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const renameButton = useRef<HTMLButtonElement>(null);
  const seed = Array.from(project.id).reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0, 0);
  const [ink, paper] = palettes[seed % palettes.length];
  const style = { "--cover-ink": ink, "--cover-paper": paper, "--tilt": (seed % 55 - 27) + "deg" } as CSSProperties;

  function finish() {
    setEditing(false);
    requestAnimationFrame(() => renameButton.current?.focus());
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !draft.trim()) return;
    setSaving(true);
    try { await onRename(project.id, draft.trim()); finish(); }
    catch (err) { setError(err instanceof Error ? err.message : "Rename failed."); }
    finally { setSaving(false); }
  }

  return <article className="project-card library-project" data-cover={["orbit","stripes","frames"][seed%3]} style={style}>
    <button className="project-cover" onClick={() => onOpen(project.id)} aria-label={`Open ${project.name}`}>
      <span className="cover-orbits" aria-hidden="true">{Array.from({length: 9}, (_, i) =>
        <i key={i} style={{ inset: (i * 4) + "%" }} />)}</span>
      <span className="cover-monogram" aria-hidden="true">{Array.from(project.name.trim())[0]?.toUpperCase()}</span>
      <span className="cover-play" aria-hidden="true"><Play size={15}/></span>
    </button>
    <div className="project-body">
      {editing ? <form onSubmit={save} className="rename-project">
        <label>Project name<input autoFocus value={draft} maxLength={100} disabled={saving}
          onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)}
          onKeyDown={e => { if (e.key === "Escape" && !saving) finish(); }} /></label>
        <div><button disabled={saving || !draft.trim()}>{saving ? "Saving…" : "Save"}</button>
          <button type="button" disabled={saving} onClick={finish}>Cancel</button></div>
        {error && <small role="alert">{error}</small>}
      </form> : <>
        <h3 className="project-name">{project.name}</h3>
        <time dateTime={project.updatedAt}>Updated {date.format(new Date(project.updatedAt))}</time>
        <div className="project-tools"><Button size="sm" variant="ghost" onClick={() => onOpen(project.id)}>Open editor <ArrowUpRight size={14}/></Button>
          <DropdownMenu.Root><DropdownMenu.Trigger asChild><Button ref={renameButton} variant="ghost" size="icon" aria-label={"Actions for "+project.name}><Ellipsis size={18}/></Button></DropdownMenu.Trigger>
            <DropdownMenu.Portal><DropdownMenu.Content className="ui-menu" align="end" sideOffset={6}>
              <DropdownMenu.Item onSelect={()=>{setDraft(project.name);setError("");setEditing(true);}}><Pencil size={14}/>Rename</DropdownMenu.Item>
              <DropdownMenu.Item data-danger="" onSelect={()=>onDelete(project)}><Trash2 size={14}/>Delete</DropdownMenu.Item>
            </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root></div>
      </>}
    </div>
  </article>;
}
